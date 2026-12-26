import { randomUUID } from 'node:crypto';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { monitorNames, observation, type Observation } from '../data/platform-monitors.ts';

const event = observation.pick({ target: true, at: true, failure: true }).extend({ id: z.uuid() });
const queue = z.object({
  active: z.array(observation.shape.target),
  pending: z.array(event),
  lastSentAt: z.iso.datetime().nullable(),
  enabled: z.boolean(),
});

async function push(url: URL, item: z.infer<typeof event>) {
  const { id, target, at, failure } = item;
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
      body: JSON.stringify({ id, area: monitorNames[target], at, state: failure ? 'failed' : 'resolved', failure }),
      redirect: 'error', signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    if (response.headers.get('content-type')?.includes('application/json') && response.status !== 204) {
      const result = await response.json() as { errcode?: number; success?: boolean };
      if (result.success === false || (result.errcode != null && result.errcode !== 0)) return false;
    } else await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

// 队列独立于业务库，故障消息未送达时保留对应的恢复消息。重启后沿用事件编号。
export async function openAlerts(directory: string, url?: URL) {
  const path = join(directory, 'delivery.json');
  let state: z.infer<typeof queue>;
  try {
    state = queue.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) {
      await rename(path, path + '.' + Date.now() + '.invalid');
      console.error('已隔离损坏的告警队列，请核对未送达的消息');
    } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const files = await readdir(directory);
    const active = observation.shape.target.options.filter(target => files.includes(target + '.alert'));
    state = { active, pending: [], enabled: false, lastSentAt: null };
  }
  async function save() {
    await writeFile(path + '.tmp', JSON.stringify(state), { mode: 0o600 });
    await rename(path + '.tmp', path);
  }
  if (url && !state.enabled && !state.pending.length) state.active = [];
  state.enabled = Boolean(url);
  await save();

  return {
    async capture(samples: Observation[], healthy: Set<string>) {
      let changed = false;
      for (const { target, at, failure } of samples) {
        if (!failure && !healthy.has(target)) continue;
        if (state.active.includes(target) === Boolean(failure)) continue;
        if (failure) state.active.push(target);
        else state.active = state.active.filter(name => name !== target);
        console.error(JSON.stringify({ area: monitorNames[target], at, state: failure ? 'failed' : 'resolved', failure }));
        if (url || state.pending.length) state.pending.push({ id: randomUUID(), target, at, failure });
        changed = true;
      }
      if (changed) await save();
    },
    async flush() {
      if (!url) return;
      const deadline = Date.now() + 10_000;
      while (state.pending[0] && Date.now() < deadline) {
        if (!await push(url, state.pending[0])) {
          console.error('告警未送达，下轮继续发送');
          break;
        }
        state.pending.shift();
        state.lastSentAt = new Date().toISOString();
        await save();
      }
    },
    status() {
      return [state.enabled, state.pending.length, state.lastSentAt];
    },
  };
}
