/**
 * 环境变量清单一致性（F-44）。
 *
 * 与 deploy/test/run-deploy-tests.sh 的双向检查同口径：
 * - env-keys.txt 里的每个键都要在 apps/api/.env.example 里有条目；
 * - .env.example 里标「必填」的键（含 production 必填）都要写进 env-keys.txt。
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

async function readText(relativePath: string): Promise<string> {
  return readFile(path.join(REPO_ROOT, relativePath), 'utf8');
}

function parseExampleKeys(text: string): { readonly keys: ReadonlySet<string>; readonly required: ReadonlySet<string> } {
  const keys = new Set<string>();
  const required = new Set<string>();
  let pendingRequired = false;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      if (trimmed.includes('必填')) pendingRequired = true;
      continue;
    }
    if (trimmed.length === 0) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/u.exec(trimmed);
    if (match === null) continue;
    const key = match[1];
    if (key === undefined) continue;
    keys.add(key);
    if (pendingRequired) required.add(key);
    pendingRequired = false;
  }
  return { keys, required };
}

function parseKeyList(text: string): ReadonlySet<string> {
  return new Set(
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#')),
  );
}

describe('环境变量清单一致性', () => {
  it('env-keys.txt 与 .env.example 双向对齐，FILE_STORAGE_DIR 已列入部署必需键', async () => {
    const example = parseExampleKeys(await readText('apps/api/.env.example'));
    const listed = parseKeyList(await readText('deploy/env-keys.txt'));

    expect(example.required.has('FILE_STORAGE_DIR')).toBe(true);
    expect(listed.has('FILE_STORAGE_DIR')).toBe(true);
    for (const key of listed) {
      expect(example.keys.has(key)).toBe(true);
    }
    for (const key of example.required) {
      expect(listed.has(key)).toBe(true);
    }
  });
});