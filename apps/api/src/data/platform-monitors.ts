import { z } from 'zod';

import type { Db } from './db.ts';

export const monitorNames = { web: '网页', api: '接口', database: '数据库', backup: '数据备份' };

export const observation = z.object({
  target: z.enum(['web', 'api', 'database', 'backup']),
  at: z.iso.datetime(),
  failure: z.string().min(1).max(120).nullable(),
  latency: z.number().int().nonnegative().optional(),
  backupAt: z.iso.datetime().optional(),
  bytes: z.number().int().nonnegative().optional(),
  verifiedAt: z.iso.datetime().optional(),
  attachmentCount: z.number().int().nonnegative().optional(),
  attachmentBytes: z.number().int().nonnegative().optional(),
  restoreFailed: z.boolean().optional(),
});
export type Observation = z.infer<typeof observation>;

interface Monitor {
  checked_at: Date | null;
  state: 'pending' | 'ok' | 'failed' | 'recovering';
}

// 同一轮结果与异常一起提交。离线补报、重启或并发重复提交均不能覆盖更新的结果。
export async function recordObservations(db: Db, samples: Observation[]) {
  return db.transaction(async (tx) => {
    const healthy = new Set<string>();
    for (const sample of samples) {
      const { target, at, failure, latency, backupAt, bytes } = sample;
      const result = await tx.query<Monitor>(
        'SELECT checked_at,state FROM platform_monitors WHERE target=$1 FOR UPDATE', [target],
      );
      const previous = result.rows[0];
      if (!previous) throw new Error('监测项未初始化');
      const elapsed = Date.parse(at) - (previous.checked_at?.getTime() ?? 0);
      if (elapsed <= 0) continue;

      const source = 'monitor:' + target;
      let state = 'ok';
      if (failure !== null) {
        state = 'failed';
        // 重复故障不改变认领版本，避免运维人员在下一轮采样时无法接手。
        await tx.query(
          `INSERT INTO platform_incidents(source,area,first_at,last_at,monitor_failure)
           VALUES ($1,$2,$3,$3,$4)
           ON CONFLICT (source,coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE resolved_at IS NULL
           DO UPDATE SET occurrences=platform_incidents.occurrences+1,last_at=excluded.last_at,
                         monitor_failure=excluded.monitor_failure`,
          [source, monitorNames[target] + '异常', at, failure],
        );
      } else if (previous.state === 'failed' || previous.state === 'recovering') {
        // 多次启动不能冒充连续两轮正常，中断超过两个采样周期重新验证。
        if (target !== 'backup' && previous.state === 'recovering' && elapsed < 45_000) continue;
        if (target !== 'backup' && (previous.state === 'failed' || elapsed > 150_000)) {
          state = 'recovering';
        } else {
          let verification = '连续两次监测正常';
          if (target === 'backup') {
            verification = sample.verifiedAt ? '已隔离恢复并核对关键数据' : '备份时效、大小和完成标记校验通过';
            if (sample.verifiedAt && sample.attachmentCount !== undefined) {
              verification = `已隔离恢复数据库并核验 ${sample.attachmentCount} 份附件原文件`;
            }
          }
          await tx.query(
            `UPDATE platform_incidents SET resolved_at=$2,verification=$3,revision=gen_random_uuid()
             WHERE source=$1 AND tenant_id IS NULL AND monitor_failure IS NOT NULL AND resolved_at IS NULL`,
            [source, at, verification],
          );
        }
      }
      if (state === 'ok') healthy.add(target);
      await tx.query(
        `UPDATE platform_monitors SET state=$2,checked_at=$3,latency_ms=$4,backup_at=$5,backup_bytes=$6,
           verified_at=$7,restore_failed=$8,attachment_count=$9,attachment_bytes=$10 WHERE target=$1`,
        [target, state, at, latency, backupAt, bytes, sample.verifiedAt, sample.restoreFailed ?? false,
          sample.attachmentCount, sample.attachmentBytes],
      );
    }
    return healthy;
  });
}
