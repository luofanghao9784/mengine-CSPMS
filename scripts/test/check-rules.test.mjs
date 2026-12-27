/**
 * F-03 规则检查脚本的测试。
 *
 * 每个用例都在临时 git 仓库里制造一次真实的 diff，再让 check-rules 去读，
 * 不用手写 diff 字符串去猜解析行为。夹具内容全部是编造的假数据。
 *
 * 覆盖任务验收表：
 *   1. 三类违规各至少 2 个失败样例 + 2 个合规样例；
 *   4. label 豁免：无 label 失败、有 label 通过；
 *   5. 输入异常（diff 为空、base 不存在、diff 损坏）给明确结果，不静默通过。
 */

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { main, maskJs, parseUnifiedDiff } from '../check-rules.mjs';
import { createRepo } from './fixture-repo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cleanups = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()();
});

/**
 * 在临时仓库里造一次改动并跑检查。
 * @param {{ baseFiles?: Record<string, string>, changes?: Record<string, string | null>, labels?: string }} options
 */
function check({ baseFiles = {}, changes = {}, labels = '' }) {
  const repo = createRepo(baseFiles, changes);
  cleanups.push(repo.cleanup);
  return main({ cwd: repo.dir, base: 'main', labels });
}

function rulesOf(report) {
  return report.violations.map((violation) => violation.rule);
}

const MODULE_BASE = 'export function ping() {\n  return "pong";\n}\n';

describe('parseUnifiedDiff', () => {
  const sample = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,0 +2,2 @@',
    '+const first = 1;',
    '+const second = 2;',
    '@@ -5 +6,0 @@',
    '-const removed = 3;',
    '',
  ].join('\n');

  it('解析出新增行号与 hunk 范围', () => {
    const files = parseUnifiedDiff(sample);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe('src/a.ts');
    expect(files[0].added).toEqual([
      { line: 2, text: 'const first = 1;' },
      { line: 3, text: 'const second = 2;' },
    ]);
    expect(files[0].hunks).toEqual([
      { newStart: 2, newCount: 2 },
      { newStart: 6, newCount: 0 },
    ]);
  });

  it('新增文件与删除文件的路径分别记为 null', () => {
    const files = parseUnifiedDiff(
      [
        'diff --git a/new.ts b/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new.ts',
        '@@ -0,0 +1 @@',
        '+export const value = 1;',
        '',
      ].join('\n'),
    );
    expect(files[0].oldPath).toBe(null);
    expect(files[0].path).toBe('new.ts');
  });

  it('中文路径的八进制转义能还原', () => {
    const files = parseUnifiedDiff(
      [
        'diff --git "a/docs/\\346\\265\\213\\350\\257\\225.md" "b/docs/\\346\\265\\213\\350\\257\\225.md"',
        '--- "a/docs/\\346\\265\\213\\350\\257\\225.md"',
        '+++ "b/docs/\\346\\265\\213\\350\\257\\225.md"',
        '@@ -1 +1 @@',
        '-旧',
        '+新',
        '',
      ].join('\n'),
    );
    expect(files[0].path).toBe('docs/测试.md');
  });

  it('hunk 内的行缺少前缀标记时报错', () => {
    expect(() =>
      parseUnifiedDiff(
        [
          'diff --git a/src/a.ts b/src/a.ts',
          '--- a/src/a.ts',
          '+++ b/src/a.ts',
          '@@ -1,0 +2 @@',
          'const withoutPrefix = 1;',
          '',
        ].join('\n'),
      ),
    ).toThrow(/必须以空格、\+ 或 - 开头/u);
  });

  it('hunk 行数不足（diff 被截断）时报错', () => {
    expect(() =>
      parseUnifiedDiff(
        [
          'diff --git a/src/a.ts b/src/a.ts',
          '--- a/src/a.ts',
          '+++ b/src/a.ts',
          '@@ -1,0 +2,3 @@',
          '+const only = 1;',
          '',
        ].join('\n'),
      ),
    ).toThrow(/行数不足/u);
  });

  it('无法识别的行报错，不会默认当作没有改动', () => {
    expect(() => parseUnifiedDiff('这段不是 diff\n')).toThrow(/无法解析/u);
  });
});

describe('maskJs', () => {
  it('抹掉注释与字符串内容，但保留长度与换行', () => {
    const source = ['// catch (e) {}', 'const text = "catch (e) {}";', 'try {} catch (e) { work(); }'].join(
      '\n',
    );
    const masked = maskJs(source);
    expect(masked).toHaveLength(source.length);
    expect(masked.split('\n')).toHaveLength(3);
    expect(masked).not.toContain('catch (e) {}');
    expect(masked).toContain('try {} catch (e) { work(); }');
  });
});

describe('规则一：吞异常', () => {
  it('新增空 catch 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch {\n  }\n}\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['swallowed-exception']);
    expect(result.report.violations[0].file).toBe('apps/api/src/task.ts');
    expect(result.report.violations[0].line).toBe(8);
  });

  it('只有注释的 catch 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch (error) {\n    // 演示：这里故意什么都不做\n  }\n}\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['swallowed-exception']);
  });

  it('.catch(() => {}) 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  return fetchTask().catch(() => {});\n}\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('.catch(() => {})');
  });

  it('.catch(() => undefined) 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  return fetchTask().catch(() => undefined);\n}\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('.catch(() => undefined)');
  });

  it('catch 里记录后重抛通过', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch (error) {\n    logger.error("加载失败（演示）", error);\n    throw error;\n  }\n}\n`,
      },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });

  it('catch 里包装成新错误抛出通过', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch (error) {\n    throw new Error("读取失败（演示）", { cause: error });\n  }\n}\n`,
      },
    });
    expect(result.code).toBe(0);
  });

  it('注释与字符串里的写法不算违规', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\n// 反例写法：catch (error) {}\nconst sample = "promise.catch(() => {})";\nexport const note = sample;\n`,
      },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });

  it('删除 catch 内的处理代码导致空 catch 仍被判失败', () => {
    const result = check({
      baseFiles: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch (error) {\n    logger.error("加载失败（演示）", error);\n  }\n}\n`,
      },
      changes: {
        'apps/api/src/task.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch (error) {\n  }\n}\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['swallowed-exception']);
  });

  it('本次改动之外的历史空 catch 不追责', () => {
    const base = [
      'export function legacy() {',
      '  try {',
      '    return run();',
      '  } catch (error) {',
      '  }',
      '}',
      '',
      ...Array.from({ length: 20 }, (_, index) => `// 占位注释 ${index + 1}`),
      'export const version = "1.0.0";',
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': base },
      changes: {
        'apps/api/src/task.ts': base.replace('export const version = "1.0.0";', 'export const version = "1.0.1";'),
      },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });
});

describe('规则二：共用模块', () => {
  it('改动 packages/shared 失败', () => {
    const result = check({
      baseFiles: { 'packages/shared/src/index.ts': MODULE_BASE },
      changes: { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['shared-module']);
    expect(result.report.violations[0].file).toBe('packages/shared/src/index.ts');
  });

  it('新增 apps/api/src/auth 下的文件失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/index.ts': MODULE_BASE },
      changes: { 'apps/api/src/auth/token.ts': 'export const token = "测试-占位";\n' },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].file).toBe('apps/api/src/auth/token.ts');
  });

  it('改动 apps/api/src/permissions 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/permissions/check.ts': MODULE_BASE },
      changes: { 'apps/api/src/permissions/check.ts': `${MODULE_BASE}\nexport const scope = "测试-项目";\n` },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].file).toBe('apps/api/src/permissions/check.ts');
  });

  it('重命名离开共用模块目录同样失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/auth/token.ts': MODULE_BASE },
      changes: { 'apps/api/src/auth/token.ts': null, 'apps/api/src/legacy-token.ts': MODULE_BASE },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('shared-module');
  });

  it('改 apps/web 与普通 api 文件通过', () => {
    const result = check({
      baseFiles: {
        'apps/web/src/index.ts': MODULE_BASE,
        'apps/api/src/index.ts': MODULE_BASE,
      },
      changes: {
        'apps/web/src/index.ts': `${MODULE_BASE}\nexport const view = "测试-首页";\n`,
        'apps/api/src/index.ts': `${MODULE_BASE}\nexport const route = "测试-接口";\n`,
      },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });

  it('只改文档与脚本通过', () => {
    const result = check({
      baseFiles: { 'docs/notes.md': '# 说明\n' },
      changes: { 'docs/notes.md': '# 说明（测试-补充）\n' },
    });
    expect(result.code).toBe(0);
  });

  it('无 label 被拦住，有 label 放行（双向）', () => {
    const baseFiles = { 'packages/shared/src/index.ts': MODULE_BASE };
    const changes = { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` };

    const blocked = check({ baseFiles, changes });
    expect(blocked.code).toBe(1);
    expect(rulesOf(blocked.report)).toEqual(['shared-module']);

    const allowed = check({ baseFiles, changes, labels: 'shared-module-approved' });
    expect(allowed.code).toBe(0);
    expect(allowed.report.notes).toContain('带 label shared-module-approved，共用模块检查跳过');
  });

  it('放行 label 不影响吞异常检查', () => {
    const result = check({
      baseFiles: { 'packages/shared/src/index.ts': MODULE_BASE },
      changes: {
        'packages/shared/src/index.ts': `${MODULE_BASE}\nexport function load() {\n  try {\n    return run();\n  } catch {\n  }\n}\n`,
      },
      labels: 'shared-module-approved,test-change-approved',
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['swallowed-exception']);
  });
});

describe('规则三：放宽测试', () => {
  const TEST_BASE = [
    'import { describe, expect, it } from "vitest";',
    '',
    'describe("测试-示例", () => {',
    '  it("返回 pong", () => {',
    '    expect(ping()).toBe("pong");',
    '  });',
    '});',
    '',
  ].join('\n');

  it('新增 it.skip 与 describe.only 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: {
        'apps/api/src/task.test.ts': `${TEST_BASE}\ndescribe.only("只跑这组", () => {\n  it.skip("先跳过", () => {});\n});\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['test-relaxation', 'test-relaxation']);
    expect(result.report.violations.map((violation) => violation.line)).toEqual([9, 10]);
  });

  it('条件跳过小程序用例也要拒绝', () => {
    const result = check({
      baseFiles: { 'README.md': '测试-基准' },
      changes: {
        'apps/wechat/test/demo.test.mjs': 'it.runIf(false)("测试-甲", handler);\ntest.skipIf(true)("测试-乙", handler);\n',
      },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['test-relaxation', 'test-relaxation']);
  });

  it('新增 xit 与 test.todo 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: {
        'apps/api/src/task.test.ts': `${TEST_BASE}\nxit("以后再说", () => {});\ntest.todo("待补充");\n`,
      },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['test-relaxation', 'test-relaxation']);
  });

  it('测试配置里增大 testTimeout 失败', () => {
    const result = check({
      baseFiles: { 'vitest.config.ts': 'export default { test: { testTimeout: 5_000 } };\n' },
      changes: { 'vitest.config.ts': 'export default { test: { testTimeout: 20_000 } };\n' },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('testTimeout 从 5000 增大到 20000');
  });

  it('playwright 配置里增大 timeout 失败', () => {
    const result = check({
      baseFiles: { 'playwright.config.ts': 'export default { timeout: 30_000 };\n' },
      changes: { 'playwright.config.ts': 'export default { timeout: 60_000 };\n' },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('timeout 从 30000 增大到 60000');
  });

  it('新增 retry 失败', () => {
    const result = check({
      baseFiles: { 'vitest.config.ts': 'export default { test: { testTimeout: 5_000 } };\n' },
      changes: { 'vitest.config.ts': 'export default { test: { testTimeout: 5_000, retry: 3 } };\n' },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('retry: 3');
  });

  it('测试文件里新增 retries 失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: {
        'apps/api/src/task.test.ts': TEST_BASE.replace(
          '  it("返回 pong", () => {',
          '  it("返回 pong", { retries: 2 }, () => {',
        ),
      },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('retries: 2');
  });

  it('测试文件 expect 数量净减少失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: {
        'apps/api/src/task.test.ts': TEST_BASE.replace(
          '    expect(ping()).toBe("pong");',
          '    ping();',
        ),
      },
    });
    expect(result.code).toBe(1);
    expect(result.report.violations[0].message).toContain('expect 数量从 1 减少到 0');
  });

  it('删除整个测试文件按 expect 归零处理', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: { 'apps/api/src/task.test.ts': null },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['test-relaxation']);
  });

  it('新增断言与新增用例通过', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: {
        'apps/api/src/task.test.ts': `${TEST_BASE}describe("测试-补充", () => {\n  it("返回字符串", () => {\n    expect(ping()).toBeTypeOf("string");\n    expect(ping()).toHaveLength(4);\n  });\n});\n`,
      },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });

  it('缩短 timeout 与 retry: 0 通过', () => {
    const result = check({
      baseFiles: {
        'vitest.config.ts': 'export default { test: { testTimeout: 5_000, retry: 2 } };\n',
      },
      changes: {
        'vitest.config.ts': 'export default { test: { testTimeout: 2_000, retry: 0 } };\n',
      },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });

  it('注释里的 skip 与字符串里的 retry 不算违规', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.test.ts': TEST_BASE },
      changes: {
        'apps/api/src/task.test.ts': `${TEST_BASE}\n// 不要写 it.skip\nconst reminder = "retry: 5";\nexport const hint = reminder;\n`,
      },
    });
    expect(result.code).toBe(0);
  });

  it('无 label 被拦住，有 label 放行（双向）', () => {
    const baseFiles = { 'apps/api/src/task.test.ts': TEST_BASE };
    const changes = { 'apps/api/src/task.test.ts': `${TEST_BASE}\nit.skip("临时跳过", () => {});\n` };

    const blocked = check({ baseFiles, changes });
    expect(blocked.code).toBe(1);
    expect(rulesOf(blocked.report)).toEqual(['test-relaxation']);

    const allowed = check({ baseFiles, changes, labels: 'test-change-approved' });
    expect(allowed.code).toBe(0);
    expect(allowed.report.notes).toContain('带 label test-change-approved，放宽测试检查跳过');
  });

  it('放宽测试的 label 不能放行共用模块改动', () => {
    const result = check({
      baseFiles: { 'packages/shared/src/index.ts': MODULE_BASE },
      changes: { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
      labels: 'test-change-approved',
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toEqual(['shared-module']);
  });
});

describe('输入异常', () => {
  it('diff 为空时以退出码 2 失败，不静默通过', () => {
    const result = check({ baseFiles: { 'apps/api/src/task.ts': MODULE_BASE } });
    expect(result.code).toBe(2);
    expect(result.output).toContain('diff 为空');
  });

  it('基准分支不存在时以退出码 2 失败', () => {
    const repo = createRepo({ 'apps/api/src/task.ts': MODULE_BASE }, {});
    cleanups.push(repo.cleanup);
    const result = main({ cwd: repo.dir, base: 'origin/不存在的分支', labels: '' });
    expect(result.code).toBe(2);
    expect(result.output).toContain('不存在');
  });

  it('非法参数以退出码 2 失败', () => {
    const repo = createRepo({ 'apps/api/src/task.ts': MODULE_BASE }, {});
    cleanups.push(repo.cleanup);
    const run = spawnSync(
      process.execPath,
      [path.join(here, '..', 'check-rules.mjs'), '--不存在的参数'],
      { cwd: repo.dir, encoding: 'utf8' },
    );
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('无法识别的参数');
  });

  it('命令行入口在有违规时返回退出码 1', () => {
    const repo = createRepo(
      { 'packages/shared/src/index.ts': MODULE_BASE },
      { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    );
    cleanups.push(repo.cleanup);
    const run = spawnSync(process.execPath, [path.join(here, '..', 'check-rules.mjs'), '--base', 'main'], {
      cwd: repo.dir,
      encoding: 'utf8',
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('[失败] 共用模块');
    expect(run.stdout).toContain('结论：规则检查未通过');
  });

  it('命令行入口在合规改动时返回退出码 0', () => {
    const repo = createRepo(
      { 'apps/api/src/task.ts': MODULE_BASE },
      { 'apps/api/src/task.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    );
    cleanups.push(repo.cleanup);
    const run = spawnSync(process.execPath, [path.join(here, '..', 'check-rules.mjs'), '--base', 'main'], {
      cwd: repo.dir,
      encoding: 'utf8',
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('结论：规则检查通过。');
  });

  it('label 可通过 --labels 传入', () => {
    const repo = createRepo(
      { 'packages/shared/src/index.ts': MODULE_BASE },
      { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    );
    cleanups.push(repo.cleanup);
    const run = spawnSync(
      process.execPath,
      [path.join(here, '..', 'check-rules.mjs'), '--base', 'main', '--labels', 'shared-module-approved'],
      { cwd: repo.dir, encoding: 'utf8' },
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('[豁免] 带 label shared-module-approved');
  });

  // CI 里 label 走 env: PR_LABELS，不拼进 shell 命令；这里验证脚本确实从环境变量读取，
  // 并且含引号、$() 的 label 只是普通字符串，不会被当成命令执行。
  it('label 可通过环境变量 PR_LABELS 传入', () => {
    const repo = createRepo(
      { 'packages/shared/src/index.ts': MODULE_BASE },
      { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    );
    cleanups.push(repo.cleanup);
    const run = spawnSync(process.execPath, [path.join(here, '..', 'check-rules.mjs'), '--base', 'main'], {
      cwd: repo.dir,
      encoding: 'utf8',
      env: { ...process.env, PR_LABELS: 'shared-module-approved,test-change-approved' },
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('[豁免] 带 label shared-module-approved');
    expect(run.stdout).toContain('[豁免] 带 label test-change-approved');
  });

  it('环境变量里的 label 含引号或 $() 时只当作普通字符串', () => {
    const repo = createRepo(
      { 'packages/shared/src/index.ts': MODULE_BASE },
      { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    );
    cleanups.push(repo.cleanup);
    // 名字里带命令替换与引号，但并不是真正的豁免 label：必须按字面串比较、不等价于 shared-module-approved。
    const tricky = 'shared-module-approved$(echo 执行了),带"引号"的label';
    const run = spawnSync(process.execPath, [path.join(here, '..', 'check-rules.mjs'), '--base', 'main'], {
      cwd: repo.dir,
      encoding: 'utf8',
      env: { ...process.env, PR_LABELS: tricky },
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('[失败] 共用模块');
    expect(run.stdout).not.toContain('[豁免]');
  });

  it('环境变量 PR_LABELS 为空时按无 label 处理', () => {
    const repo = createRepo(
      { 'packages/shared/src/index.ts': MODULE_BASE },
      { 'packages/shared/src/index.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    );
    cleanups.push(repo.cleanup);
    const run = spawnSync(process.execPath, [path.join(here, '..', 'check-rules.mjs'), '--base', 'main'], {
      cwd: repo.dir,
      encoding: 'utf8',
      env: { ...process.env, PR_LABELS: '' },
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('[失败] 共用模块');
  });

  it('正常改动能给出可读报告', () => {
    const result = check({
      baseFiles: { 'apps/api/src/task.ts': MODULE_BASE },
      changes: { 'apps/api/src/task.ts': `${MODULE_BASE}\nexport const added = true;\n` },
    });
    expect(result.code).toBe(0);
    expect(result.output).toContain('[通过] 吞异常');
    expect(result.output).toContain('[通过] 共用模块');
    expect(result.output).toContain('[通过] 放宽测试');
    expect(result.output).toContain('[通过] 仓储范围参数');
    expect(result.output).toContain('[通过] 范围伪造入口');
    expect(result.output).toContain('结论：规则检查通过。');
  });
});

describe('仓储范围参数（F-20b）', () => {
  const GOOD_FN = [
    "import type { TenantScope } from '../permissions/scope.ts';",
    "import type { Db } from './db.ts';",
    'export async function listWidgets(db: Db, scope: TenantScope): Promise<void> {',
    '  await db.query(`SELECT id FROM projects WHERE tenant_id = $1`, [scope.tenantId]);',
    '}',
    '',
  ].join('\n');

  const BAD_FN = [
    "import type { Db } from './db.ts';",
    'export async function listWidgets(db: Db, tenantId: string): Promise<void> {',
    '  await db.query(`SELECT id FROM projects WHERE tenant_id = $1`, [tenantId]);',
    '}',
    '',
  ].join('\n');

  it('缺少 Scope 第二参数时失败', () => {
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/widget-bad.ts': BAD_FN },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('data-scope');
    expect(result.output).toContain('[失败] 仓储范围参数');
  });

  it('带 TenantScope 第二参数时通过', () => {
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/widget-good.ts': GOOD_FN },
    });
    expect(result.code).toBe(0);
    expect(rulesOf(result.report)).not.toContain('data-scope');
    expect(result.output).toContain('[通过] 仓储范围参数');
  });

  it('查 projects 但 SQL 无 tenant_id、且无 Scope 参数时失败', () => {
    const leakFn = [
      "import type { Db } from './db.ts';",
      'export async function leakProject(db: Db, projectId: string) {',
      '  await db.query(`SELECT * FROM projects WHERE id = $1`, [projectId]);',
      '}',
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/leak-project.ts': leakFn },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('data-scope');
  });

  it('参数名含 Scope 但类型为 string 时失败', () => {
    const leakMembers = [
      "import type { Db } from './db.ts';",
      'export async function leakMembers(db: Db, noScope: string, memberId: string) {',
      '  await db.query(`SELECT id FROM tenant_members WHERE tenant_id = $1 AND id = $2`, [noScope, memberId]);',
      '}',
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/leak-members.ts': leakMembers },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('data-scope');
  });
});

describe('范围伪造入口（F-20b）', () => {
  it('生产路径引用 tenantScopeForProvisioning 失败', () => {
    const bad = [
      "import { tenantScopeForProvisioning } from '../permissions/scope.ts';",
      'export function leak() { return tenantScopeForProvisioning("00000000-0000-4000-8000-000000000001"); }',
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/permissions/me.ts': bad },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('provisioning-scope');
  });

  it('测试文件引用 tenantScopeForProvisioning 通过', () => {
    const ok = [
      "import { tenantScopeForProvisioning } from '../permissions/scope.ts';",
      "describe('x', () => { it('y', () => { expect(tenantScopeForProvisioning('t')).toBeDefined(); }); });",
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/scope-provision-ok.test.ts': ok },
    });
    expect(rulesOf(result.report)).not.toContain('provisioning-scope');
  });

  it('生产路径 import test-scope.ts 失败', () => {
    const bad = [
      "import { tScope } from '../data/test-scope.ts';",
      'export function leak() { return tScope("00000000-0000-4000-8000-000000000001"); }',
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/permissions/leak-scope.ts': bad },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('provisioning-scope');
  });

  it('生产路径调用 pScope 失败', () => {
    const bad = [
      "import { projectScopeForProvisioning } from '../permissions/scope.ts';",
      'export function leak(t: string, p: string) { return projectScopeForProvisioning(t, p); void pScope(t, p); }',
      "import { pScope } from './test-scope.ts';",
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/leak-p.ts': bad },
    });
    expect(result.code).toBe(1);
    expect(rulesOf(result.report)).toContain('provisioning-scope');
  });

  it('测试文件 import test-scope 通过', () => {
    const ok = [
      "import { tScope } from './test-scope.ts';",
      "it('x', () => { expect(tScope('t')).toBeDefined(); });",
      '',
    ].join('\n');
    const result = check({
      baseFiles: { 'apps/api/src/data/placeholder.ts': 'export {};\n' },
      changes: { 'apps/api/src/data/test-scope-use.test.ts': ok },
    });
    expect(rulesOf(result.report)).not.toContain('provisioning-scope');
  });
});

describe('自身作为改动文件', () => {
  it('check-rules.mjs 本身不会被误判为吞异常', () => {
    const source = readFileSync(path.join(here, '..', 'check-rules.mjs'), 'utf8');
    const result = check({
      baseFiles: { 'scripts/check-rules.mjs': '/**\n * 占位（测试-旧版本）\n */\nexport const version = 0;\n' },
      changes: { 'scripts/check-rules.mjs': source },
    });
    expect(result.code).toBe(0);
    expect(result.report.violations).toEqual([]);
  });
});

describe('业务改动的测试提示', () => {
  it('小程序页面改动不能用其他端测试代替，无专项用例时明确提示', () => {
    const result = check({ baseFiles: { 'README.md': '测试-基准' }, changes: {
      'apps/wechat/miniprogram/pages/demo/demo.wxml': '<view>测试-示例</view>',
      'e2e/tests/demo.spec.ts': 'export const demo = true;',
    } });
    expect(result.code).toBe(0);
    expect(result.output).toContain('::warning::apps/wechat 有业务改动');
  });

  it('同端专项测试消除提示，文档不触发提示，删除测试不能当作补充', () => {
    const result = check({
      baseFiles: { 'apps/api/src/demo.test.ts': 'export const sample = true;' },
      changes: {
        'apps/api/src/demo.test.ts': null,
        'apps/api/src/demo.ts': MODULE_BASE,
        'apps/wechat/miniprogram/lib/demo.js': MODULE_BASE,
        'apps/wechat/test/demo.test.mjs': 'export const demo = true;',
        'apps/web/src/demo.md': '测试说明',
      },
    });
    expect(result.report.reminders).toHaveLength(1);
    expect(result.report.reminders[0]).toContain('apps/api 有业务改动');
  });
});
