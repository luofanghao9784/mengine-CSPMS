/**
 * F-31b：迁移 SQL 角色授权静态检查的正反用例。
 *
 * 反向用例（应放行）覆盖仓库允许的写法：PUBLIC、CURRENT_USER、SESSION_USER、
 * 以及用 DO 块 + pg_roles 判过存在性的具体角色；正向用例（应报违规）覆盖
 * 事故当时的写法（裸 GRANT / REVOKE）与同类变体（ALTER OWNER TO、ALTER DEFAULT
 * PRIVILEGES、双引号标识符、只判了别的角色）。
 */

import { describe, expect, it } from 'vitest';

import { findHardcodedRoleGrants } from './migration-role-grants.ts';

const GUARDED_APP_GRANTS = `DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT, INSERT, UPDATE ON auth_sessions TO mengine_app;
    REVOKE DELETE ON auth_sessions FROM mengine_app;
  END IF;
END
$$;`;

describe('迁移 SQL 角色授权检查', () => {
  it('正向：裸 GRANT ... TO mengine_app 报违规，并给出行号与角色', () => {
    const sql = ['-- F-31 原始写法', 'GRANT SELECT, INSERT, UPDATE ON auth_sessions TO mengine_app;'].join(
      '\n',
    );

    expect(findHardcodedRoleGrants(sql)).toEqual([
      {
        line: 2,
        role: 'mengine_app',
        statement: 'GRANT SELECT, INSERT, UPDATE ON auth_sessions TO mengine_app',
      },
    ]);
  });

  it('正向：裸 REVOKE ... FROM 具体角色报违规', () => {
    const violations = findHardcodedRoleGrants('REVOKE DELETE ON auth_sessions FROM mengine_app;');

    expect(violations.map((violation) => violation.role)).toEqual(['mengine_app']);
  });

  it('正向：ALTER TABLE ... OWNER TO 具体角色报违规', () => {
    const violations = findHardcodedRoleGrants('ALTER TABLE auth_sessions OWNER TO jianli_demo;');

    expect(violations.map((violation) => violation.role)).toEqual(['jianli_demo']);
  });

  it('正向：ALTER DEFAULT PRIVILEGES ... GRANT ... TO 具体角色报违规', () => {
    const sql =
      'ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public\n' +
      '  GRANT SELECT ON TABLES TO mengine_app;';

    expect(findHardcodedRoleGrants(sql).map((violation) => violation.role)).toEqual(['mengine_app']);
  });

  it('正向：双引号标识符与多个角色同样拦下', () => {
    const violations = findHardcodedRoleGrants('GRANT SELECT ON auth_sessions TO "mengine_app", jianli_demo;');

    expect(violations.map((violation) => violation.role)).toEqual(['mengine_app', 'jianli_demo']);
  });

  it('反向：PUBLIC / CURRENT_USER / SESSION_USER 不报违规', () => {
    const sql = [
      'GRANT SELECT ON auth_sessions TO PUBLIC;',
      'REVOKE DELETE ON auth_sessions FROM CURRENT_USER;',
      'GRANT USAGE ON SCHEMA public TO SESSION_USER;',
    ].join('\n');

    expect(findHardcodedRoleGrants(sql)).toEqual([]);
  });

  it('反向：DO 块里用 pg_roles 判过存在性的角色放行', () => {
    expect(findHardcodedRoleGrants(GUARDED_APP_GRANTS)).toEqual([]);
  });

  it('正向：DO 块里判的是别的角色，授权本角色仍报违规', () => {
    const sql = `DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'another_app') THEN
    GRANT SELECT ON auth_sessions TO mengine_app;
  END IF;
END
$$;`;

    expect(findHardcodedRoleGrants(sql).map((violation) => violation.role)).toEqual(['mengine_app']);
  });

  it('正向：块外的裸授权不能被块内的存在性判断豁免', () => {
    const sql = `GRANT SELECT ON auth_sessions TO mengine_app;

${GUARDED_APP_GRANTS}`;

    expect(findHardcodedRoleGrants(sql).map((violation) => violation.line)).toEqual([1]);
  });

  it('反向：注释里的示例语句不算违规', () => {
    const sql = [
      '-- 反例：GRANT SELECT ON auth_sessions TO mengine_app;',
      '/* REVOKE DELETE ON auth_sessions FROM jianli_demo; */',
    ].join('\n');

    expect(findHardcodedRoleGrants(sql)).toEqual([]);
  });
});