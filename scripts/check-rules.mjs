/**
 * F-03 CI 规则检查（手册 3.1 规则 3）。
 *
 * 读取当前分支相对基准分支（默认 origin/main）的 diff，检出三类问题：
 *   1. 吞异常：空 catch、只有注释的 catch、.catch(() => {})、.catch(() => undefined)；
 *   2. 越界改共用模块：diff 触及 packages/shared、apps/api/src/auth、apps/api/src/permissions，
 *      除非 PR 带 label shared-module-approved；
 *   3. 放宽测试：新增 skip/only/todo/xit/xdescribe、增大 testTimeout/timeout、新增 retry/retries、
 *      测试文件 expect 数量净减少，除非 PR 带 label test-change-approved。
 *
 * 退出码：0 通过；1 有违规；2 输入或解析失败。
 * 基准不存在、diff 为空、diff 无法解析、diff 与 HEAD 内容不一致，一律按失败处理，不静默通过。
 * 脚本只用 Node 内置模块，不需要安装依赖。
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export class RulesCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RulesCheckError';
  }
}

const SHARED_MODULE_PATTERNS = [
  /^packages\/shared\//u,
  /^apps\/api\/src\/auth\//u,
  /^apps\/api\/src\/permissions\//u,
];
const SHARED_MODULE_LABEL = 'shared-module-approved';
const TEST_CHANGE_LABEL = 'test-change-approved';

const CODE_FILE_PATTERN = /\.(?:[cm]?[jt]sx?)$/iu;
const TEST_FILE_PATTERNS = [
  /\.(?:test|spec)\.[cm]?[jt]sx?$/iu,
  /(?:^|\/)__tests__\//u,
  /(?:^|\/)(?:tests?|e2e)\//u,
];
const TEST_CONFIG_PATTERN = /(?:^|\/)(?:vitest|jest|playwright)\.config\.[cm]?[jt]s$/u;

// 下列匹配都跑在「注释与字符串已被抹成空格」的文本上，避免把注释、字符串里的写法当成代码。
const TEST_PENDING_PATTERN = /\.(?:skip|skipIf|runIf|only|todo)\b|(?:\bxit|\bxdescribe)\s*\(/u;
// 只把非零重试当作放宽；retry: 0 是收紧，不算违规。
const RETRY_PATTERN = /\b(?:retry|retries)\s*[:=]\s*([1-9]\d*)/u;
const EXPECT_PATTERN = /\bexpect\s*(?:\.|\()/gu;
const TIMEOUT_KEYS = ['testTimeout', 'timeout'];

const DIFF_METADATA_PATTERN =
  /^(?:index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files |Subproject commit )/u;

const RULE_ORDER = [
  'swallowed-exception',
  'shared-module',
  'test-relaxation',
  'data-scope',
  'provisioning-scope',
];
const RULE_TITLES = {
  'swallowed-exception': '吞异常',
  'shared-module': '共用模块',
  'test-relaxation': '放宽测试',
  'data-scope': '仓储范围参数',
  'provisioning-scope': '范围伪造入口',
};

const DATA_LAYER_DIR = /^apps\/api\/src\/data\//u;
const DATA_SCOPE_FILE_WHITELIST = new Set([
  'apps/api/src/data/db.ts',
  'apps/api/src/data/db-unavailable.ts',
  'apps/api/src/data/errors.ts',
  'apps/api/src/data/types.ts',
  'apps/api/src/data/test-phone.ts',
  'apps/api/src/data/test-scope.ts',
  'apps/api/src/data/users-test-helpers.ts',
  'apps/api/src/data/users.ts',
  'apps/api/src/data/tenants.ts',
  'apps/api/src/data/tenant-access.ts',
  'apps/api/src/data/project-access.ts',
]);
const DATA_SCOPE_FN_WHITELIST = new Set([
  'provisionTenantOwnerMember',
  'listMembershipsForUser',
  'listProjectMembershipsForUser',
  'findRoleIdByCode',
  'findProjectByIdGlobal',
]);
const DATA_BUSINESS_TABLE_PATTERN =
  /\b(?:FROM|INTO|UPDATE|JOIN)\s+(?:projects|tenant_members|project_members|parties|project_status_events|project_parties)\b/iu;
const EXPORT_FN_PATTERN = /export\s+(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/gu;
const SCOPE_PARAM_TYPE_PATTERN = /:\s*\w+Scope\b/u;
const TEMPLATE_CONST_PATTERN = /const\s+(\w+)\s*=\s*`([^`\\]*(?:\\.[^`\\]*)*)`/gsu;
const PROVISIONING_SCOPE_NAMES = [
  'tenantScopeForProvisioning',
  'projectScopeForProvisioning',
  'selfScopeForProvisioning',
];
const TEST_SCOPE_IMPORT_PATTERN = /(?:from|import)\s+['"][^'"]*\/test-scope\.ts['"]/u;
const TEST_SCOPE_HELPER_PATTERN = /\b(?:tScope|pScope)\s*\(/u;
const PROVISIONING_SCOPE_ALLOWED = [
  /^apps\/api\/src\/permissions\/scope\.ts$/u,
  /^apps\/api\/src\/data\/test-scope\.ts$/u,
  /^apps\/api\/src\/routes\/access-test-seed\.ts$/u,
  /^apps\/api\/src\/db\/seed-demo\.ts$/u,
  /\.(?:test|spec)\.[cm]?[jt]sx?$/iu,
];

const HELP_TEXT = `用法：node scripts/check-rules.mjs [--base <ref>] [--labels <label1,label2>]

读取当前分支相对基准（默认 origin/main）的 diff，检查：
  1. 吞异常：空 catch、只有注释的 catch、.catch(() => {})、.catch(() => undefined)
  2. 共用模块：改动 packages/shared、apps/api/src/auth、apps/api/src/permissions
     需要 label ${SHARED_MODULE_LABEL}
  3. 放宽测试：新增 skip/only/todo/xit/xdescribe、增大 testTimeout/timeout、
     新增 retry/retries、expect 数量净减少，需要 label ${TEST_CHANGE_LABEL}
  4. 仓储范围：apps/api/src/data/ 下触及业务表的导出函数须有 *Scope 第二参数（白名单除外）；
     含 SQL 模板常量展开，不因漏写 tenant_id 而跳过
  5. 范围伪造入口：*ForProvisioning 仅允许测试、test-scope、种子文件引用

退出码：0 通过；1 有违规；2 输入或解析失败。
`;

function git(args, { cwd, allowFailure = false } = {}) {
  try {
    return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (allowFailure) return null;
    const detail = String(error.stderr ?? '').trim();
    throw new RulesCheckError(`git ${args.join(' ')} 执行失败${detail ? `：${detail}` : ''}`);
  }
}

const C_STYLE_ESCAPES = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  '\\': 0x5c,
};

/**
 * 解析 git 的 C 风格引号路径（非 ASCII 字节按八进制转义，例如 "scripts/\346\265\213.ts"）。
 * 先还原成字节再按 UTF-8 解码，避免多字节字符被逐个字节拆开。
 */
function unquoteGitPath(value) {
  const inner = value.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== '\\') {
      bytes.push(...new TextEncoder().encode(ch));
      continue;
    }
    i += 1;
    const escape = inner[i];
    if (escape === undefined) throw new RulesCheckError(`diff 中的路径转义不完整：${value}`);
    const mapped = C_STYLE_ESCAPES[escape];
    if (mapped !== undefined) {
      bytes.push(mapped);
      continue;
    }
    const octal = inner.slice(i, i + 3);
    if (/^[0-7]{3}$/u.test(octal)) {
      bytes.push(Number.parseInt(octal, 8) & 0xff);
      i += 2;
      continue;
    }
    throw new RulesCheckError(`diff 中的路径含无法识别的转义：${value}`);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
}

function decodeGitPath(raw) {
  const value = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const decoded = value.startsWith('"') ? unquoteGitPath(value) : value;
  return decoded.replace(/^[ab]\//u, '');
}

/**
 * 严格解析 unified diff。无法识别的行、行数不足的 hunk、缺少前缀的内容行都抛错，
 * 不会因为解析不了就当成「没有改动、检查通过」。
 *
 * 返回 [{ path, oldPath, added: [{ line, text }], hunks: [{ newStart, newCount }] }]：
 * added 是新增行及其在新文件里的行号，hunks 用于判断某段代码是否落在本次改动范围内。
 */
export function parseUnifiedDiff(diffText) {
  const files = [];
  let current = null;
  let hunk = null;
  const lines = diffText.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;

    if (hunk && line.startsWith('\\')) continue;

    if (hunk && (hunk.oldRemaining > 0 || hunk.newRemaining > 0)) {
      const marker = line[0];
      if (marker === ' ') {
        hunk.oldRemaining -= 1;
        hunk.newRemaining -= 1;
        hunk.newLine += 1;
        continue;
      }
      if (marker === '-') {
        hunk.oldRemaining -= 1;
        continue;
      }
      if (marker === '+') {
        if (!current?.path) {
          throw new RulesCheckError(`diff 第 ${lineNumber} 行：新增行所属文件无法确定`);
        }
        current.added.push({ line: hunk.newLine, text: line.slice(1) });
        hunk.newRemaining -= 1;
        hunk.newLine += 1;
        continue;
      }
      throw new RulesCheckError(
        `diff 第 ${lineNumber} 行无法解析：hunk 内的行必须以空格、+ 或 - 开头`,
      );
    }

    hunk = null;

    if (line.startsWith('diff --git ')) {
      current = { path: null, oldPath: null, added: [], hunks: [] };
      files.push(current);
      continue;
    }
    if (line.startsWith('--- ')) {
      if (!current) throw new RulesCheckError(`diff 第 ${lineNumber} 行：--- 出现在 diff --git 之前`);
      const oldPath = decodeGitPath(line.slice(4));
      current.oldPath = oldPath === '/dev/null' ? null : oldPath;
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (!current) throw new RulesCheckError(`diff 第 ${lineNumber} 行：+++ 出现在 diff --git 之前`);
      const newPath = decodeGitPath(line.slice(4));
      current.path = newPath === '/dev/null' ? null : newPath;
      continue;
    }
    if (line.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
      if (!match) throw new RulesCheckError(`diff 第 ${lineNumber} 行：hunk 头格式无法解析`);
      if (!current) throw new RulesCheckError(`diff 第 ${lineNumber} 行：hunk 头出现在 diff --git 之前`);
      if (!current.path && !current.oldPath) {
        throw new RulesCheckError(`diff 第 ${lineNumber} 行：hunk 头缺少所属文件`);
      }
      const newStart = Number(match[3]);
      const newCount = match[4] === undefined ? 1 : Number(match[4]);
      hunk = {
        oldRemaining: match[2] === undefined ? 1 : Number(match[2]),
        newRemaining: newCount,
        newLine: newStart,
      };
      current.hunks.push({ newStart, newCount });
      continue;
    }
    if (DIFF_METADATA_PATTERN.test(line)) continue;

    throw new RulesCheckError(`diff 第 ${lineNumber} 行无法解析：${line.slice(0, 80)}`);
  }

  if (hunk && (hunk.oldRemaining > 0 || hunk.newRemaining > 0)) {
    throw new RulesCheckError('diff 末尾的 hunk 行数不足，diff 可能被截断');
  }

  return files;
}

/** 解析 --name-status -z 输出。 */
export function parseNameStatus(raw) {
  const tokens = raw.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') tokens.pop();

  const changes = [];
  let index = 0;
  while (index < tokens.length) {
    const statusToken = tokens[index];
    index += 1;
    const status = statusToken[0];
    if (!/^[ACDMRT]$/u.test(status)) {
      throw new RulesCheckError(`无法解析 --name-status 中的状态：${statusToken}`);
    }
    if (status === 'R' || status === 'C') {
      const oldPath = tokens[index];
      const newPath = tokens[index + 1];
      index += 2;
      if (!oldPath || !newPath) {
        throw new RulesCheckError('--name-status 输出不完整：重命名记录缺少路径');
      }
      changes.push({ status, oldPath, path: newPath });
      continue;
    }
    const filePath = tokens[index];
    index += 1;
    if (!filePath) throw new RulesCheckError('--name-status 输出不完整：缺少路径');
    changes.push({ status, oldPath: null, path: filePath });
  }
  return changes;
}

/**
 * 扫描 JS/TS 源码，把注释（keepStrings 为 false 时还包括字符串）内容替换成空格，
 * 长度与换行保持不变，偏移量能对回原文件。
 *
 * 抹字符串用于「代码结构」判断（catch 块是否为空），避免把字符串里的文本当成代码；
 * 保留字符串用于「配置数值」判断，因为配置项的键可能带引号（{ "testTimeout": 5000 }）。
 * 已知限制：不识别正则字面量，正则里的引号会按普通字符处理。
 */
function scrub(text, { keepStrings }) {
  const chars = text.split('');
  const blank = (from, to) => {
    for (let i = from; i < to; i += 1) {
      if (chars[i] !== '\n') chars[i] = ' ';
    }
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '/') {
      let end = text.indexOf('\n', i);
      if (end < 0) end = text.length;
      blank(i, end);
      i = end;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? text.length : close + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === ch) {
          j += 1;
          break;
        }
        if (ch !== '`' && text[j] === '\n') break;
        j += 1;
      }
      if (!keepStrings) blank(i, j);
      i = j;
      continue;
    }
    i += 1;
  }

  return chars.join('');
}

/** 抹掉注释与字符串内容，用于代码结构判断。 */
export function maskJs(text) {
  return scrub(text, { keepStrings: false });
}

/** 只抹掉注释、保留字符串，用于扫描配置项数值。 */
export function stripComments(text) {
  return scrub(text, { keepStrings: true });
}

function computeLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function makeContext(text) {
  const lineStarts = computeLineStarts(text);
  return { text, masked: maskJs(text), lineStarts };
}

function lineIndexAt(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lineStarts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function skipSpaces(text, from) {
  let i = from;
  while (i < text.length && /\s/u.test(text[i])) i += 1;
  return i;
}

function previousNonSpace(text, from) {
  for (let i = from; i >= 0; i -= 1) {
    if (!/\s/u.test(text[i])) return text[i];
  }
  return '';
}

/**
 * 从开括号找到配对的闭括号，返回闭括号下标；找不到（截断或括号不匹配）返回 -1。
 */
function matchBracket(text, openIndex) {
  const open = text[openIndex];
  if (open !== '{' && open !== '(') return -1;
  const close = open === '{' ? '}' : ')';
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === open) {
      depth += 1;
      continue;
    }
    if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return i;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** Promise 的 .catch 回调是不是「什么都没做」。 */
function classifyCatchCallback(argument) {
  const text = argument.trim();
  const arrow = text.indexOf('=>');
  if (arrow < 0) return null;
  const params = text.slice(0, arrow).trim();
  if (!/^(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)$/u.test(params)) return null;

  const body = text.slice(arrow + 2).trim();
  if (body === 'undefined') return '.catch(() => undefined) 没有处理异常';
  if (body.startsWith('{') && body.endsWith('}') && body.slice(1, -1).trim() === '') {
    return '.catch(() => {}) 是空处理，异常被吞掉';
  }
  return null;
}

/**
 * 判断 masked[position] 处的 catch 是否吞异常。
 * 返回 null 表示不是吞异常（含「不是 try-catch / 不是 .catch 回调」），
 * { message } 表示违规，{ error } 表示无法判定（按解析失败处理）。
 */
function inspectCatch(masked, position) {
  const startsWithDot = previousNonSpace(masked, position - 1) === '.';
  let i = skipSpaces(masked, position + 'catch'.length);

  if (startsWithDot) {
    if (masked[i] !== '(') return null;
    const close = matchBracket(masked, i);
    if (close < 0) return { error: '括号不匹配，无法判断 .catch 的回调' };
    return { message: classifyCatchCallback(masked.slice(i + 1, close)), spanEnd: close + 1 };
  }

  // try-catch 的 catch 前面一定是 try 块的右括号，借此排除同名方法或属性。
  if (previousNonSpace(masked, position - 1) !== '}') return null;

  if (masked[i] === '(') {
    const close = matchBracket(masked, i);
    if (close < 0) return { error: '括号不匹配，无法判断 catch 的参数' };
    i = skipSpaces(masked, close + 1);
  }
  if (masked[i] !== '{') return null;
  const close = matchBracket(masked, i);
  if (close < 0) return { error: '大括号不匹配，无法判断 catch 块' };
  const spanEnd = close + 1;
  if (masked.slice(i + 1, close).trim() === '') {
    return { message: 'catch 块为空，异常被吞掉', spanEnd };
  }
  return { message: null, spanEnd };
}

function findCatchPositions(maskedText) {
  const positions = [];
  let index = maskedText.indexOf('catch');
  while (index !== -1) {
    const before = index === 0 ? '' : maskedText[index - 1];
    const after = maskedText[index + 'catch'.length] ?? '';
    if (!/[\w$]/u.test(before) && !/[\w$]/u.test(after)) positions.push(index);
    index = maskedText.indexOf('catch', index + 'catch'.length);
  }
  return positions;
}

function isTestFile(file) {
  return TEST_FILE_PATTERNS.some((pattern) => pattern.test(file));
}

function isTestConfig(file) {
  return TEST_CONFIG_PATTERN.test(file);
}

function countExpects(maskedText) {
  return [...maskedText.matchAll(EXPECT_PATTERN)].length;
}

function maxNumericSetting(text, key) {
  // 允许带引号的键：{ "testTimeout": 5000 } 与 { testTimeout: 5000 } 都要识别。
  const pattern = new RegExp(`\\b["']?${key}["']?\\s*[:=]\\s*([\\d_]+)`, 'gu');
  let max = null;
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[1].replaceAll('_', ''));
    if (Number.isFinite(value) && (max === null || value > max)) max = value;
  }
  return max;
}

/** hunk 覆盖的新文件行号区间；纯删除的 hunk（newCount = 0）按删除位置所在的一行算。 */
function hunkRanges(hunks) {
  return hunks.map((hunk) => ({
    from: hunk.newStart,
    to: hunk.newCount === 0 ? hunk.newStart : hunk.newStart + hunk.newCount - 1,
  }));
}

function intersects(ranges, fromLine, toLine) {
  return ranges.some((range) => fromLine <= range.to && toLine >= range.from);
}

function checkSwallowedExceptions(parsedFiles, getContext) {
  const violations = [];
  for (const file of parsedFiles) {
    if (!file.path || !CODE_FILE_PATTERN.test(file.path)) continue;
    const context = getContext(file.path);
    if (!context) continue;
    const ranges = hunkRanges(file.hunks);
    if (ranges.length === 0) continue;

    for (const position of findCatchPositions(context.masked)) {
      const lineIndex = lineIndexAt(context.lineStarts, position);
      const finding = inspectCatch(context.masked, position);
      if (finding?.error) {
        throw new RulesCheckError(`文件 ${file.path} 第 ${lineIndex + 1} 行：${finding.error}`);
      }
      if (!finding?.message) continue;

      const spanEndLine = lineIndexAt(context.lineStarts, finding.spanEnd - 1);
      if (!intersects(ranges, lineIndex + 1, spanEndLine + 1)) continue;

      const lineStart = context.lineStarts[lineIndex];
      const lineEnd = context.lineStarts[lineIndex + 1] ?? context.text.length + 1;
      violations.push({
        rule: 'swallowed-exception',
        file: file.path,
        line: lineIndex + 1,
        message: finding.message,
        snippet: context.text.slice(lineStart, lineEnd - 1).trim(),
      });
    }
  }
  return violations;
}

function checkSharedModules(changedFiles) {
  const touched = new Map();
  for (const change of changedFiles) {
    for (const file of [change.path, change.oldPath]) {
      if (!file) continue;
      if (SHARED_MODULE_PATTERNS.some((pattern) => pattern.test(file))) touched.set(file, change.status);
    }
  }
  return [...touched.entries()].map(([file, status]) => ({
    rule: 'shared-module',
    file,
    line: null,
    message: `改动了共用模块（${status}），需要 label ${SHARED_MODULE_LABEL} 才能修改`,
  }));
}

function checkTestRelaxations({ parsedFiles, changedFiles, getContext, loadBase }) {
  const violations = [];

  for (const file of parsedFiles) {
    if (!file.path || file.added.length === 0) continue;
    const testFile = isTestFile(file.path);
    const testConfig = isTestConfig(file.path);
    if (!testFile && !testConfig) continue;
    const context = getContext(file.path);
    if (!context) continue;

    const lineText = (lineNumber) => {
      const start = context.lineStarts[lineNumber - 1];
      const end = context.lineStarts[lineNumber] ?? context.text.length + 1;
      if (start === undefined) return '';
      return context.text.slice(start, end - 1).trim();
    };

    for (const added of file.added) {
      const start = context.lineStarts[added.line - 1];
      if (start === undefined) {
        throw new RulesCheckError(
          `文件 ${file.path} 的第 ${added.line} 行超出范围，diff 与 HEAD 内容不一致`,
        );
      }
      const end = context.lineStarts[added.line] ?? context.text.length + 1;
      // 用屏蔽后的文本做匹配，注释掉的 skip 或字符串里的 "retry: 3" 不算违规。
      const maskedLine = context.masked.slice(start, end - 1);

      if (testFile) {
        const pending = TEST_PENDING_PATTERN.exec(maskedLine);
        if (pending) {
          violations.push({
            rule: 'test-relaxation',
            file: file.path,
            line: added.line,
            message: `新增 ${pending[0].trim()}，疑似跳过或限定测试`,
            snippet: lineText(added.line),
          });
        }
      }
      const retry = RETRY_PATTERN.exec(maskedLine);
      if (retry) {
        violations.push({
          rule: 'test-relaxation',
          file: file.path,
          line: added.line,
          message: `新增 ${retry[0].trim()}，疑似用重试掩盖偶发失败`,
          snippet: lineText(added.line),
        });
      }
    }
  }

  for (const change of changedFiles) {
    const basePath = change.status === 'A' ? null : (change.oldPath ?? change.path);
    const headPath = change.status === 'D' ? null : change.path;
    const samplePath = headPath ?? basePath;
    if (!samplePath) continue;

    const baseText = basePath ? loadBase(basePath) : null;
    const headText = headPath ? (getContext(headPath)?.text ?? null) : null;

    if (isTestConfig(samplePath) && baseText !== null && headText !== null) {
      const baseCode = stripComments(baseText);
      const headCode = stripComments(headText);
      for (const key of TIMEOUT_KEYS) {
        const before = maxNumericSetting(baseCode, key);
        const after = maxNumericSetting(headCode, key);
        if (before !== null && after !== null && after > before) {
          violations.push({
            rule: 'test-relaxation',
            file: samplePath,
            line: null,
            message: `测试配置里的 ${key} 从 ${before} 增大到 ${after}`,
          });
        }
      }
    }

    if (![basePath, headPath].some((file) => file && isTestFile(file))) continue;
    if (baseText === null) continue;
    const before = countExpects(maskJs(baseText));
    const after = headText === null ? 0 : countExpects(maskJs(headText));
    if (after < before) {
      violations.push({
        rule: 'test-relaxation',
        file: samplePath,
        line: null,
        message: `测试文件里的 expect 数量从 ${before} 减少到 ${after}`,
      });
    }
  }

  return violations;
}

/** 收集文件内 `const NAME = \`...\`` 模板片段，供 SQL 展开。 */
export function collectTemplateConstMap(fileText) {
  const map = new Map();
  let match;
  TEMPLATE_CONST_PATTERN.lastIndex = 0;
  while ((match = TEMPLATE_CONST_PATTERN.exec(fileText)) !== null) {
    map.set(match[1], match[2]);
  }
  return map;
}

/** 将函数体与其引用的 SQL 模板常量拼成用于静态检查的 SQL 表面。 */
export function sqlSurfaceForFunction(fileText, body) {
  const constMap = collectTemplateConstMap(fileText);
  let surface = body;
  for (const [name, tpl] of constMap) {
    if (body.includes(`\${${name}}`)) {
      surface += `\n${tpl}`;
    }
  }
  return surface;
}

/** 第二参须为类型注解 *Scope，不接受参数名里带 Scope 的字符串参数。 */
export function secondParamHasScopeType(paramSegment) {
  return SCOPE_PARAM_TYPE_PATTERN.test(paramSegment);
}

/**
 * F-20b：`apps/api/src/data/` 导出函数若 SQL 触及业务表（含模板常量展开），
 * 第二个参数（`db` 之后）的类型注解须为 *Scope。
 */
function checkDataLayerScope(changedFiles, getContext) {
  const violations = [];

  for (const change of changedFiles) {
    const filePath = change.path;
    if (filePath === null || change.status === 'D') continue;
    if (!DATA_LAYER_DIR.test(filePath)) continue;
    if (DATA_SCOPE_FILE_WHITELIST.has(filePath)) continue;
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(filePath)) continue;

    const context = getContext(filePath);
    if (!context) continue;
    const text = context.text;

    let match;
    EXPORT_FN_PATTERN.lastIndex = 0;
    while ((match = EXPORT_FN_PATTERN.exec(text)) !== null) {
      const fnName = match[1];
      const params = match[2];
      if (DATA_SCOPE_FN_WHITELIST.has(fnName)) continue;

      const bodyStart = match.index;
      const nextExport = text.indexOf('export ', bodyStart + match[0].length);
      const body = text.slice(bodyStart, nextExport === -1 ? text.length : nextExport);
      const sqlSurface = sqlSurfaceForFunction(text, body);

      if (!DATA_BUSINESS_TABLE_PATTERN.test(sqlSurface)) {
        continue;
      }

      const parts = params
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.length < 2) {
        violations.push({
          rule: 'data-scope',
          file: filePath,
          line: null,
          message: `导出函数 ${fnName} 查询业务表但缺少范围参数（db 之后须有 *Scope）`,
        });
        continue;
      }
      const secondParam = parts[1];
      if (!secondParamHasScopeType(secondParam)) {
        violations.push({
          rule: 'data-scope',
          file: filePath,
          line: null,
          message: `导出函数 ${fnName} 第二参数类型须为 *Scope，当前为「${secondParam}」`,
        });
      }
    }
  }

  return violations;
}

/** 禁止生产代码直接引用 *ForProvisioning（测试/种子路径除外）。 */
function checkProvisioningScopeImports(changedFiles, getContext) {
  const violations = [];
  for (const change of changedFiles) {
    const filePath = change.path;
    if (filePath === null || change.status === 'D') continue;
    if (!filePath.startsWith('apps/api/')) continue;
    if (PROVISIONING_SCOPE_ALLOWED.some((pattern) => pattern.test(filePath))) continue;

    const context = getContext(filePath);
    if (!context) continue;

    for (const name of PROVISIONING_SCOPE_NAMES) {
      if (context.text.includes(name)) {
        violations.push({
          rule: 'provisioning-scope',
          file: filePath,
          line: null,
          message: `不得引用 ${name}（仅测试/种子/test-scope 允许）；请用 scopeFromAccess、tenantScopeOf 或 scopeFromActiveMembership`,
        });
      }
    }
    if (TEST_SCOPE_IMPORT_PATTERN.test(context.text)) {
      violations.push({
        rule: 'provisioning-scope',
        file: filePath,
        line: null,
        message: '不得 import data/test-scope.ts（仅测试/种子/permissions/scope.ts 允许）；请用 scopeFromAccess、tenantScopeOf 或 scopeFromActiveMembership',
      });
    }
    if (TEST_SCOPE_HELPER_PATTERN.test(context.text)) {
      violations.push({
        rule: 'provisioning-scope',
        file: filePath,
        line: null,
        message: '不得调用 tScope / pScope（仅测试/种子/permissions/scope.ts 允许）；请用 scopeFromAccess、tenantScopeOf 或 scopeFromActiveMembership',
      });
    }
  }
  return violations;
}

// 只提示同一端是否同步改过测试，具体场景、权限和回归断言仍由评审核对。
function testReminders(changes) {
  const tests = changes.filter(change => change.status !== 'D' &&
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(change.path));
  const reminders = [];
  for (const [area, source] of [
    ['apps/api', 'src/'], ['apps/web', 'src/'], ['apps/wechat', 'miniprogram/'], ['packages/shared', 'src/'],
  ]) {
    const business = changes.some(({ path }) => path.startsWith(area + '/' + source) &&
      !isTestFile(path) && /\.(?:[cm]?[jt]sx?|wxml|wxss|json|css)$/u.test(path));
    if (!business) continue;
    const covered = tests.some(({ path }) => path.startsWith(area + '/') ||
      (area !== 'apps/wechat' && path.startsWith('e2e/tests/')));
    if (!covered) reminders.push(area + ' 有业务改动，未发现同步新增或修改的测试，请核对回归和双向权限用例');
  }
  return reminders;
}

/**
 * 纯函数核心：给定解析好的 diff 与文件读取函数，返回违规列表。
 * loadBase/loadHead 返回文件内容，文件在该版本不存在时返回 null。
 */
export function analyze({ parsedFiles, changedFiles, labels, loadBase, loadHead }) {
  const contexts = new Map();
  const getContext = (file) => {
    if (!contexts.has(file)) {
      const text = loadHead(file);
      contexts.set(file, text === null ? null : makeContext(text));
    }
    return contexts.get(file);
  };

  const notes = [];
  const violations = [...checkSwallowedExceptions(parsedFiles, getContext)];

  if (labels.has(SHARED_MODULE_LABEL)) {
    notes.push(`带 label ${SHARED_MODULE_LABEL}，共用模块检查跳过`);
  } else {
    violations.push(...checkSharedModules(changedFiles));
  }

  if (labels.has(TEST_CHANGE_LABEL)) {
    notes.push(`带 label ${TEST_CHANGE_LABEL}，放宽测试检查跳过`);
  } else {
    violations.push(...checkTestRelaxations({ parsedFiles, changedFiles, getContext, loadBase }));
  }

  violations.push(...checkDataLayerScope(changedFiles, getContext));
  violations.push(...checkProvisioningScopeImports(changedFiles, getContext));

  const order = new Map(RULE_ORDER.map((rule, index) => [rule, index]));
  violations.sort((left, right) => {
    const byRule = (order.get(left.rule) ?? 99) - (order.get(right.rule) ?? 99);
    if (byRule !== 0) return byRule;
    if (left.file !== right.file) return left.file < right.file ? -1 : 1;
    return (left.line ?? 0) - (right.line ?? 0);
  });

  return { violations, notes };
}

export function normalizeLabels(labels) {
  return new Set(
    String(labels ?? '')
      .split(',')
      .map((label) => label.trim())
      .filter(Boolean),
  );
}

export function formatReport(report) {
  const lines = [
    '规则检查（F-03）',
    `基准：${report.base}（合并基 ${report.mergeBase.slice(0, 7)}）`,
    `变更文件 ${report.stats.changedFiles} 个，新增行 ${report.stats.addedLines} 行`,
    '',
  ];

  for (const message of report.reminders) lines.push(`::warning::${message}`);
  for (const note of report.notes) lines.push(`[豁免] ${note}`);
  if (report.notes.length > 0) lines.push('');

  for (const rule of RULE_ORDER) {
    const found = report.violations.filter((violation) => violation.rule === rule);
    if (found.length === 0) {
      lines.push(`[通过] ${RULE_TITLES[rule]}`);
      continue;
    }
    lines.push(`[失败] ${RULE_TITLES[rule]}（${found.length} 处）`);
    for (const violation of found) {
      const location = violation.line === null ? violation.file : `${violation.file}:${violation.line}`;
      lines.push(`  - ${location}  ${violation.message}`);
      if (violation.snippet) lines.push(`      | ${violation.snippet}`);
    }
  }

  lines.push('');
  lines.push(
    report.violations.length === 0
      ? '结论：规则检查通过。'
      : `结论：规则检查未通过，共 ${report.violations.length} 处违规。`,
  );
  return lines.join('\n');
}

export function runCheck({ cwd, base, labels }) {
  const repoRoot = git(['rev-parse', '--show-toplevel'], { cwd }).trim();
  const baseCommit = git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], {
    cwd: repoRoot,
    allowFailure: true,
  });
  if (!baseCommit?.trim()) {
    throw new RulesCheckError(`基准 ${base} 不存在，无法计算 diff（请检查分支名，或先执行 git fetch）`);
  }
  const headCommit = git(['rev-parse', 'HEAD'], { cwd: repoRoot }).trim();
  const mergeBase = git(['merge-base', baseCommit.trim(), headCommit], {
    cwd: repoRoot,
    allowFailure: true,
  })
    ?.trim()
    .split('\n')[0];
  if (!mergeBase) {
    throw new RulesCheckError(`基准 ${base} 与 HEAD 没有共同祖先，无法计算 diff`);
  }

  const diffText = git(
    ['diff', '--no-color', '--no-ext-diff', '--unified=0', '--find-renames', mergeBase, headCommit],
    { cwd: repoRoot },
  );
  if (diffText.trim() === '') {
    throw new RulesCheckError('diff 为空，无法判定改动内容，按失败处理（请确认基准分支是否正确）');
  }

  const changedFiles = parseNameStatus(
    git(['diff', '--name-status', '-z', '--find-renames', mergeBase, headCommit], { cwd: repoRoot }),
  );
  const parsedFiles = parseUnifiedDiff(diffText);
  if (parsedFiles.length === 0) {
    throw new RulesCheckError('diff 中没有任何文件变更记录，diff 解析失败');
  }

  const knownPaths = new Set();
  for (const change of changedFiles) {
    if (change.path) knownPaths.add(change.path);
    if (change.oldPath) knownPaths.add(change.oldPath);
  }
  for (const file of parsedFiles) {
    if (file.path && !knownPaths.has(file.path)) {
      throw new RulesCheckError(`diff 里的文件 ${file.path} 不在 --name-status 结果中，解析不可靠`);
    }
  }

  let addedLineCount = 0;
  for (const file of parsedFiles) addedLineCount += file.added.length;

  const cache = new Map();
  const loadCommitFile = (commit, file) => {
    const key = `${commit}:${file}`;
    if (!cache.has(key)) {
      cache.set(key, git(['show', key], { cwd: repoRoot, allowFailure: true }));
    }
    return cache.get(key);
  };

  const { violations, notes } = analyze({
    parsedFiles,
    changedFiles,
    labels,
    loadBase: (file) => loadCommitFile(mergeBase, file),
    loadHead: (file) => loadCommitFile(headCommit, file),
  });

  return {
    base,
    mergeBase,
    stats: { changedFiles: changedFiles.length, addedLines: addedLineCount },
    reminders: testReminders(changedFiles),
    violations,
    notes,
  };
}

export function parseArgs(argv) {
  const options = { base: 'origin/main', labels: process.env.PR_LABELS ?? '', help: false };
  const keys = new Map([
    ['--base', 'base'],
    ['--labels', 'labels'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    const separator = arg.indexOf('=');
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    const key = keys.get(flag);
    if (!key) throw new RulesCheckError(`无法识别的参数：${arg}`);
    if (separator !== -1) {
      options[key] = arg.slice(separator + 1);
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined) throw new RulesCheckError(`${flag} 缺少参数`);
    options[key] = value;
    index += 1;
  }
  return options;
}

export function main(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const base = options.base ?? 'origin/main';
  const labels = normalizeLabels(options.labels ?? process.env.PR_LABELS ?? '');

  if (options.help) return { code: 0, output: HELP_TEXT, report: null };

  let report;
  try {
    report = runCheck({ cwd, base, labels });
  } catch (error) {
    if (!(error instanceof RulesCheckError)) throw error;
    return { code: 2, output: `规则检查失败：${error.message}`, report: null };
  }

  return {
    code: report.violations.length === 0 ? 0 : 1,
    output: formatReport(report),
    report,
  };
}

function runEntry() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof RulesCheckError)) throw error;
    process.stderr.write(`规则检查失败：${error.message}\n\n${HELP_TEXT}`);
    process.exitCode = 2;
    return;
  }

  const result = main(options);
  process.stdout.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
  process.exitCode = result.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEntry();
}
