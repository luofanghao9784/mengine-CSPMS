/**
 * F-31b：迁移 SQL 里「写死应用角色名」的静态检查（不连数据库）。
 *
 * 背景：`20261129140000_f31_auth_sessions` 曾在迁移里直接写
 *   GRANT ... TO mengine_app;
 *   REVOKE ... FROM mengine_app;
 * 测试机数据库只有 jianli_demo，没有 mengine_app，迁移报 42704 后整批回滚。
 *
 * 约定的权限模型（见 README「数据库」一节与 docker/postgres/init/01-roles.sql）：
 *   - 新建表给应用角色的默认权限由建库时的 `ALTER DEFAULT PRIVILEGES` 负责；
 *   - 迁移里不应假定某个具体应用角色一定存在。
 *
 * 因此这里禁止迁移 SQL 中对**具体角色名**执行：
 *   - `GRANT ... TO <角色>`
 *   - `REVOKE ... FROM <角色>`
 *   - `ALTER ... OWNER TO <角色>`
 * 只有 `PUBLIC`、`CURRENT_USER`、`SESSION_USER`、`CURRENT_ROLE` 这些不依赖部署的
 * 目标可以无条件使用。
 *
 * 例外（F-31b 修法）：写在 `DO $$ ... $$` 里、且同一块中用
 * `IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '<角色>')` 判过存在性的写法放行。
 * 这保证 `mengine_app` 存在时仍按 F-31 原意授权/回收 DELETE，不存在时整段跳过，
 * 不会让迁移失败。判存在性的语句只在该 DO 块内生效，块外的同名授权照样报违规。
 */

/** 不依赖具体部署的角色目标。 */
const BUILTIN_GRANTEES = new Set(['public', 'current_user', 'session_user', 'current_role']);

export interface RoleGrantViolation {
  /** 迁移 SQL 中的行号（1 起算）。 */
  readonly line: number;
  /** 被写死的角色名。 */
  readonly role: string;
  /** 出问题的语句（已去掉首尾空白）。 */
  readonly statement: string;
}

interface StatementSpan {
  readonly text: string;
  /** 该语句在完整 SQL 中的起始偏移。 */
  readonly offset: number;
}

/**
 * 把 SQL 里的注释内容替换成空格，长度与换行保持不变，
 * 这样行号与偏移量能和原文件对齐，也不会把注释里的示例语句当成代码。
 */
export function stripSqlComments(sql: string): string {
  const chars = sql.split('');
  let index = 0;
  while (index < sql.length) {
    const current = sql[index];
    if (current === "'" || current === '"') {
      index = skipQuoted(sql, index);
      continue;
    }
    if (current === '$') {
      const tag = dollarTagAt(sql, index);
      if (tag !== null) {
        index = skipDollarQuoted(sql, index, tag);
        continue;
      }
    }
    if (current === '-' && sql[index + 1] === '-') {
      let end = sql.indexOf('\n', index);
      if (end < 0) end = sql.length;
      for (let i = index; i < end; i += 1) chars[i] = ' ';
      index = end;
      continue;
    }
    if (current === '/' && sql[index + 1] === '*') {
      let end = sql.indexOf('*/', index + 2);
      end = end < 0 ? sql.length : end + 2;
      for (let i = index; i < end; i += 1) {
        if (chars[i] !== '\n') chars[i] = ' ';
      }
      index = end;
      continue;
    }
    index += 1;
  }
  return chars.join('');
}

function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === quote) {
      if (text[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

function dollarTagAt(text: string, start: number): string | null {
  const match = /^\$[A-Za-z_0-9]*\$/u.exec(text.slice(start));
  return match === null ? null : match[0];
}

function skipDollarQuoted(text: string, start: number, tag: string): number {
  const close = text.indexOf(tag, start + tag.length);
  return close < 0 ? text.length : close + tag.length;
}

/**
 * 按顶层 `;` 切分语句；引号与美元引用的内容不参与切分。
 * `baseOffset` 用于递归到 DO 块内部时仍能报告原文行号。
 */
function splitStatements(text: string, baseOffset: number): StatementSpan[] {
  const statements: StatementSpan[] = [];
  let start = 0;
  let index = 0;
  while (index < text.length) {
    const current = text[index];
    if (current === "'" || current === '"') {
      index = skipQuoted(text, index);
      continue;
    }
    if (current === '$') {
      const tag = dollarTagAt(text, index);
      if (tag !== null) {
        index = skipDollarQuoted(text, index, tag);
        continue;
      }
    }
    if (current === ';') {
      statements.push({ text: text.slice(start, index), offset: baseOffset + start });
      start = index + 1;
    }
    index += 1;
  }
  if (text.slice(start).trim() !== '') {
    statements.push({ text: text.slice(start), offset: baseOffset + start });
  }
  return statements;
}

/** 行号（1 起算）。 */
function lineAt(sql: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < sql.length; index += 1) {
    if (sql[index] === '\n') line += 1;
  }
  return line;
}

/** 去掉标识符两侧的双引号，并统一成小写便于和内置目标比较。 */
function normalizeRole(token: string): string {
  const trimmed = token.trim();
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2
      ? trimmed.slice(1, -1)
      : trimmed;
  return unquoted.toLowerCase();
}

/**
 * 取 `... TO a, b` / `... FROM a CASCADE` 这类片段里的角色列表。
 * 动态 SQL 占位符（如 `%I`）保留原样，按具体名字处理（本仓库不允许这种写法）。
 */
function parseRoleList(tail: string): string[] {
  let value = tail;
  const withGrantOption = /\bWITH\s+GRANT\s+OPTION\b[\s\S]*$/iu.exec(value);
  if (withGrantOption !== null) value = value.slice(0, withGrantOption.index);
  const cascade = /\b(?:CASCADE|RESTRICT)\b[\s\S]*$/iu.exec(value);
  if (cascade !== null) value = value.slice(0, cascade.index);

  return value
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token !== '')
    .map((token) => token.replace(/^(?:GROUP|ROLE)\s+/iu, '').trim())
    .filter((token) => token !== '');
}

/** 收集一个 DO 块里被判过存在性的角色（只认 IF EXISTS ... pg_roles 的写法）。 */
function collectGuardedRoles(body: string): Set<string> {
  const guarded = new Set<string>();
  const guard =
    /\bIF\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+pg_roles\s+WHERE\s+rolname\s*(?:=\s*'([^']+)'|IN\s*\(([^)]*)\))\s*\)/giu;
  for (const match of body.matchAll(guard)) {
    const single = match[1];
    if (single !== undefined) guarded.add(normalizeRole(single));
    const list = match[2];
    if (list !== undefined) {
      for (const item of list.matchAll(/'([^']*)'/gu)) {
        const role = item[1];
        if (role !== undefined) guarded.add(normalizeRole(role));
      }
    }
  }
  return guarded;
}

/** 一条语句里需要检查的角色目标：语句片段 + 角色 + 关键字位置。 */
interface RoleTarget {
  readonly role: string;
  readonly at: number;
}

function roleTargetsIn(statement: string): RoleTarget[] {
  const targets: RoleTarget[] = [];
  const collect = (pattern: RegExp) => {
    for (const match of statement.matchAll(pattern)) {
      for (const role of parseRoleList(match[1] ?? '')) {
        targets.push({ role, at: match.index });
      }
    }
  };

  // GRANT ... TO <角色>：ALTER DEFAULT PRIVILEGES 里的 GRANT 一并覆盖。
  collect(/\bGRANT\b[\s\S]*?\bTO\b([\s\S]*)$/gu);
  // REVOKE ... FROM <角色>。
  collect(/\bREVOKE\b[\s\S]*?\bFROM\b([\s\S]*)$/gu);
  // ALTER ... OWNER TO <角色>。
  collect(/\bALTER\b[\s\S]*?\bOWNER\s+TO\b([\s\S]*)$/gu);

  return targets;
}

function inspectStatement(
  sql: string,
  statement: StatementSpan,
  guarded: ReadonlySet<string>,
): RoleGrantViolation[] {
  const trimmedStart = statement.text.trimStart();
  const leading = statement.text.length - trimmedStart.length;
  const text = trimmedStart.trimEnd();
  if (text === '') return [];
  const statementOffset = statement.offset + leading;

  const doMatch = /^DO\s+(\$[A-Za-z_0-9]*\$)/iu.exec(text);
  if (doMatch !== null) {
    const tag = doMatch[1];
    if (tag !== undefined) {
      const bodyStart = doMatch[0].length;
      const bodyEnd = text.lastIndexOf(tag);
      if (bodyEnd > bodyStart) {
        const body = stripSqlComments(text.slice(bodyStart, bodyEnd));
        const bodyOffset = statementOffset + bodyStart;
        const innerGuarded = collectGuardedRoles(body);
        const violations: RoleGrantViolation[] = [];
        for (const inner of splitStatements(body, bodyOffset)) {
          violations.push(...inspectStatement(sql, inner, innerGuarded));
        }
        return violations;
      }
    }
    // DO 块无法解析（缺结束标签）：按普通语句处理，宁可报错也不放行。
  }

  const violations: RoleGrantViolation[] = [];
  for (const target of roleTargetsIn(text)) {
    if (BUILTIN_GRANTEES.has(normalizeRole(target.role))) continue;
    if (guarded.has(normalizeRole(target.role))) continue;
    violations.push({
      line: lineAt(sql, statementOffset + target.at),
      role: normalizeRole(target.role),
      statement: text.split('\n')[0]?.trim() ?? text,
    });
  }
  return violations;
}

/**
 * 扫描一条迁移 SQL，返回所有写死具体角色名做授权/回收/改属主的位置。
 * 返回值非空即视为违规；空数组表示通过。
 */
export function findHardcodedRoleGrants(sql: string): RoleGrantViolation[] {
  const withoutComments = stripSqlComments(sql);
  const violations: RoleGrantViolation[] = [];
  for (const statement of splitStatements(withoutComments, 0)) {
    violations.push(...inspectStatement(withoutComments, statement, new Set()));
  }
  return violations;
}