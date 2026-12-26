import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  CredentialsPathError,
  assertCredentialsFileOutsideRepo,
  assertCredentialsParentWritable,
} from './credentials-path.ts';

const FAKE_REPO = path.join(os.tmpdir(), 'mengine-fake-repo-P1');
const OUTSIDE_DIR = path.join(fs.realpathSync.native(os.tmpdir()), 'mengine-outside-creds-P1');

function prepareFakeRepo(): void {
  fs.rmSync(FAKE_REPO, { recursive: true, force: true });
  fs.mkdirSync(path.join(FAKE_REPO, 'packages', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(FAKE_REPO, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
}

afterEach(() => {
  fs.rmSync(FAKE_REPO, { recursive: true, force: true });
  fs.rmSync(OUTSIDE_DIR, { recursive: true, force: true });
});

describe('assertCredentialsFileOutsideRepo', () => {
  it('拒绝相对路径', () => {
    prepareFakeRepo();
    expect(() => assertCredentialsFileOutsideRepo('相对路径/creds.txt', FAKE_REPO)).toThrow(
      CredentialsPathError,
    );
  });

  it('拒绝仓库根目录下的绝对路径', () => {
    prepareFakeRepo();
    const inside = path.join(FAKE_REPO, 'probe-creds.txt');
    expect(() => assertCredentialsFileOutsideRepo(inside, FAKE_REPO)).toThrow(CredentialsPathError);
  });

  it('拒绝 packages 目录下的路径', () => {
    prepareFakeRepo();
    const inside = path.join(FAKE_REPO, 'packages', 'shared', 'creds.txt');
    expect(() => assertCredentialsFileOutsideRepo(inside, FAKE_REPO)).toThrow(CredentialsPathError);
  });

  it('拒绝指向仓库内的符号链接', () => {
    prepareFakeRepo();
    fs.mkdirSync(OUTSIDE_DIR, { recursive: true });
    const target = path.join(FAKE_REPO, 'secret.txt');
    fs.writeFileSync(target, 'x');
    const link = path.join(OUTSIDE_DIR, 'link-creds.txt');
    fs.symlinkSync(target, link);
    expect(() => assertCredentialsFileOutsideRepo(link, FAKE_REPO)).toThrow(CredentialsPathError);
  });

  it('允许仓库外的绝对路径', () => {
    prepareFakeRepo();
    fs.mkdirSync(OUTSIDE_DIR, { recursive: true });
    const outside = path.join(OUTSIDE_DIR, 'owner.txt');
    expect(assertCredentialsFileOutsideRepo(outside, FAKE_REPO)).toBe(outside);
  });
});

describe('assertCredentialsParentWritable', () => {
  it('目录不存在时拒绝', () => {
    expect(() =>
      assertCredentialsParentWritable(path.join(os.tmpdir(), 'mengine-missing-dir-P1', 'creds.txt')),
    ).toThrow(CredentialsPathError);
  });
});