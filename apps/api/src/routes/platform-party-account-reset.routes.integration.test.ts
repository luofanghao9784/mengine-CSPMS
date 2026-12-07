import { randomUUID } from 'node:crypto';

import { expect, it } from 'vitest';

import type { Db } from '../data/db.ts';
import type { PartyType } from '../data/types.ts';
import { registerDatabaseSuite } from '../db/test-support.ts';
import { ERROR_CODES } from '../errors.ts';
import { ACCESS_TEST_PASSWORD, loginToken } from './access-test-seed.ts';
import {
  expectRouteError,
  headers,
  onlyRow,
  withPartyEditHarness,
} from './platform-party-account-edit.test-support.ts';
import { findSensitiveLogLeak } from './platform-user-reset-log-guard.ts';

function resetUrl(partyId: string, memberId: string, type: PartyType, tenantId?: string): string {
  return `/platform/parties/${partyId}/contacts/${memberId}/reset-password?type=${type}${tenantId === undefined ? '' : `&tenantId=${tenantId}`}`;
}

function credentialRow(db: Db, id: string) {
  return onlyRow<{ password_hash: string; must_change_password: boolean; token_version: number }>(
    db,
    'SELECT password_hash, must_change_password, token_version FROM users WHERE id = $1',
    id,
  );
}

function sessionRow(db: Db, id: string) {
  return onlyRow<{ id: string; revoked: boolean }>(
    db,
    'SELECT id, revoked_at IS NOT NULL AS revoked FROM auth_sessions WHERE user_id = $1',
    id,
  );
}

function auditCount(db: Db, id: string) {
  return onlyRow<{ count: number }>(
    db,
    "SELECT count(*)::int AS count FROM auth_events WHERE target_user_id = $1 AND event_type = 'password_reset'",
    id,
  );
}

registerDatabaseSuite('平台参建单位联系人重置口令', (database) => {
  it('只重置显式目标，与公司侧同样返回一次性口令、吊销会话并审计真实操作者', async () => {
    await withPartyEditHarness(database, 'reset_ok', async ({ app, db, logs, fixture }) => {
      const { a, b, platform, companyAdmin, platformToken, companyToken, contactToken } = fixture;
      const otherContactToken = await loginToken(app, b.contact.phone);
      const old = await credentialRow(db, a.contact.id);
      const oldSession = await sessionRow(db, a.contact.id);
      const bystander = await credentialRow(db, b.contact.id);
      const bystanderSession = await sessionRow(db, b.contact.id);
      expect(oldSession.revoked).toBe(false);
      expect((await auditCount(db, a.contact.id)).count).toBe(0);
      const me = (token: string) => app.inject({ method: 'GET', url: '/auth/me', headers: headers(token) });
      expect((await me(contactToken)).statusCode).toBe(200);
      const secondToken = await loginToken(app, a.contact.phone);
      const before = await db.query<{ id: string; revoked: boolean }>(
        'SELECT id, revoked_at IS NOT NULL AS revoked FROM auth_sessions WHERE user_id = $1 ORDER BY id',
        [a.contact.id],
      );
      expect(before.rows).toHaveLength(2);
      expect(before.rows.every((row) => !row.revoked)).toBe(true);

      const keys = (response: { body: string; json<T>(): T }) => {
        const body = response.json<{ temporaryPassword: string }>();
        expect(Object.keys(body)).toEqual(['temporaryPassword']);
        expect(body.temporaryPassword).toMatch(/^[\x21-\x7e]{20}$/u);
        expect(response.body).not.toContain(a.contact.phone);
        expect(response.body).not.toContain(ACCESS_TEST_PASSWORD);
        expect(response.body).not.toContain(old.password_hash);
        return body;
      };
      const reset = await app.inject({
        method: 'POST',
        url: resetUrl(a.party.id, a.member.id, 'owner', a.tenantId),
        headers: headers(platformToken, b.tenantId),
      });
      expect(reset.statusCode).toBe(200);
      expect(reset.headers['cache-control']).toBe('no-store');
      const { temporaryPassword } = keys(reset);
      const updated = await credentialRow(db, a.contact.id);
      expect(updated.password_hash).not.toBe(temporaryPassword);
      expect(updated.password_hash).not.toBe(old.password_hash);
      expect(updated.token_version).toBe(old.token_version + 1);
      expect(updated.must_change_password).toBe(true);
      const revoked = await db.query(
        'SELECT id, revoked_at IS NOT NULL AS revoked FROM auth_sessions WHERE user_id = $1 ORDER BY id',
        [a.contact.id],
      );
      expect(revoked.rows).toHaveLength(2);
      expect(revoked.rows).toEqual(before.rows.map((row) => ({ id: row.id, revoked: true })));

      expectRouteError(await me(contactToken), 401, ERROR_CODES.unauthenticated);
      expectRouteError(await me(secondToken), 401, ERROR_CODES.unauthenticated);
      expect((await me(otherContactToken)).statusCode).toBe(200);
      expect(await credentialRow(db, b.contact.id)).toEqual(bystander);
      expect(await sessionRow(db, b.contact.id)).toEqual(bystanderSession);
      expect((await auditCount(db, b.contact.id)).count).toBe(0);

      const audit = await onlyRow<{ event_type: string; actor_user_id: string; target_user_id: string; ip_address: string }>(
        db,
        "SELECT event_type, actor_user_id, target_user_id, ip_address FROM auth_events WHERE target_user_id = $1 AND event_type = 'password_reset'",
        a.contact.id,
      );
      expect(audit).toEqual({
        actor_user_id: platform.id,
        target_user_id: a.contact.id,
        event_type: 'password_reset',
        ip_address: '127.0.0.1',
      });

      const login = (password: string) => app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { phone: a.contact.phone, password },
      });
      expectRouteError(await login(ACCESS_TEST_PASSWORD), 401, ERROR_CODES.invalidCredentials);
      const loginWithNewPassword = await login(temporaryPassword);
      expect(loginWithNewPassword.statusCode).toBe(200);
      const newSession = loginWithNewPassword.json<{ token: string; mustChangePassword: boolean }>();
      expect(newSession.mustChangePassword).toBe(true);
      expect((await me(newSession.token)).statusCode).toBe(200);

      const companyReset = await app.inject({
        method: 'POST',
        url: `/company/parties/${a.party.id}/contacts/${a.member.id}/reset-password?type=owner`,
        headers: headers(companyToken, a.tenantId),
      });
      expect(companyReset.statusCode).toBe(reset.statusCode);
      expect(companyReset.headers['cache-control']).toBe(reset.headers['cache-control']);
      const companyPassword = keys(companyReset).temporaryPassword;
      expect(companyPassword).not.toBe(temporaryPassword);
      expectRouteError(await login(temporaryPassword), 401, ERROR_CODES.invalidCredentials);
      expectRouteError(await me(newSession.token), 401, ERROR_CODES.unauthenticated);
      expect((await auditCount(db, a.contact.id)).count).toBe(2);
      const companyAudit = await onlyRow(
        db,
        "SELECT actor_user_id, target_user_id FROM auth_events WHERE actor_user_id = $1 AND event_type = 'password_reset'",
        companyAdmin.id,
      );
      expect(companyAudit).toEqual({ actor_user_id: companyAdmin.id, target_user_id: a.contact.id });

      const logText = logs.join('');
      expect(logs.length).toBeGreaterThan(0);
      for (const sensitive of [a.contact.phone, b.contact.phone, ACCESS_TEST_PASSWORD, temporaryPassword, companyPassword]) {
        expect(logText).not.toContain(sensitive);
      }
      expect(findSensitiveLogLeak(logText)).toBeNull();
    });
  });

  it('错误公司、单位、类型、联系人和权限都保持凭据、会话与审计零写入', async () => {
    await withPartyEditHarness(database, 'reset_scope', async ({ app, db, fixture }) => {
      const { a, b, platformToken, companyToken, contactToken } = fixture;
      await loginToken(app, b.contact.phone);
      const readState = () => Promise.all([
        credentialRow(db, a.contact.id),
        credentialRow(db, b.contact.id),
        sessionRow(db, a.contact.id),
        sessionRow(db, b.contact.id),
        auditCount(db, a.contact.id),
        auditCount(db, b.contact.id),
        onlyRow(db, 'SELECT id, is_active, deleted_at FROM parties WHERE id = $1', a.party.id),
        onlyRow(db, 'SELECT id, is_active, deleted_at FROM tenant_members WHERE id = $1', a.member.id),
      ]);
      const before = await readState();
      const url = resetUrl(a.party.id, a.member.id, 'owner', a.tenantId);
      const reset = (target: string, auth: Record<string, string>) =>
        app.inject({ method: 'POST', url: target, headers: auth });
      for (const tenantId of [undefined, '非法公司ID']) {
        expectRouteError(
          await reset(resetUrl(a.party.id, a.member.id, 'owner', tenantId), headers(platformToken, a.tenantId)),
          400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！',
        );
      }
      for (const target of [
        resetUrl(a.party.id, a.member.id, 'owner', b.tenantId),
        resetUrl(a.party.id, b.member.id, 'owner', a.tenantId),
        resetUrl(b.party.id, a.member.id, 'owner', b.tenantId),
        resetUrl(a.party.id, a.member.id, 'contractor', a.tenantId),
        resetUrl(a.party.id, randomUUID(), 'owner', a.tenantId),
      ]) {
        const response = await reset(target, headers(platformToken, a.tenantId));
        expectRouteError(response, 404, ERROR_CODES.notFound, '联系人不存在');
        expect(response.json()).not.toHaveProperty('temporaryPassword');
        expect(response.body).not.toContain(a.contact.phone);
      }
      for (const auth of [
        headers(companyToken),
        headers(companyToken, a.tenantId),
        headers(contactToken, a.tenantId),
      ]) {
        expectRouteError(await reset(url, auth), 403, ERROR_CODES.forbidden);
      }
      expectRouteError(await reset(url, headers()), 401, ERROR_CODES.unauthenticated);
      expect(await readState()).toEqual(before);

      const bUrl = resetUrl(b.party.id, b.member.id, 'owner', b.tenantId);
      await db.query('UPDATE tenant_members SET is_active = FALSE, deleted_at = NOW() WHERE id = $1', [b.member.id]);
      const memberBefore = await onlyRow(db, 'SELECT * FROM tenant_members WHERE id = $1', b.member.id);
      expectRouteError(await reset(bUrl, headers(platformToken)), 404, ERROR_CODES.notFound, '联系人不存在');
      expect(await onlyRow(db, 'SELECT * FROM tenant_members WHERE id = $1', b.member.id)).toEqual(memberBefore);
      await db.query('UPDATE tenant_members SET is_active = TRUE, deleted_at = NULL WHERE id = $1', [b.member.id]);
      await db.query('UPDATE parties SET is_active = FALSE, deleted_at = NOW() WHERE id = $1', [b.party.id]);
      const partyBefore = await onlyRow(db, 'SELECT * FROM parties WHERE id = $1', b.party.id);
      expectRouteError(await reset(bUrl, headers(platformToken)), 404, ERROR_CODES.notFound, '联系人不存在');
      expect(await onlyRow(db, 'SELECT * FROM parties WHERE id = $1', b.party.id)).toEqual(partyBefore);
      await db.query('UPDATE tenants SET is_active = FALSE WHERE id = $1', [b.tenantId]);
      for (const target of [bUrl, resetUrl(a.party.id, a.member.id, 'owner', randomUUID())]) {
        expectRouteError(await reset(target, headers(platformToken, a.tenantId)),
          404, ERROR_CODES.tenantNotFound, '公司不存在或已停用');
      }
      expect(await readState()).toEqual(before);
    });
  });
});
