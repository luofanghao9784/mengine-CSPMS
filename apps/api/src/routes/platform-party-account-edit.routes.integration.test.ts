import { randomUUID } from 'node:crypto';

import { redactPhone } from '@mengine/shared';
import { expect, it } from 'vitest';

import type { Db } from '../data/db.ts';
import { DATA_ERROR_CODES } from '../data/errors.ts';
import { updatePartyAccount } from '../data/party-accounts.ts';
import { createParty } from '../data/parties.ts';
import { addProjectMember } from '../data/project-members.ts';
import { createProject } from '../data/projects.ts';
import { addTenantMember } from '../data/tenant-members.ts';
import { nextUniqueTestPhone } from '../data/test-phone.ts';
import { pScope, tScope } from '../data/test-scope.ts';
import type { PartyType } from '../data/types.ts';
import { registerDatabaseSuite } from '../db/test-support.ts';
import { ERROR_CODES } from '../errors.ts';
import {
  expectRouteError,
  headers,
  onlyRow,
  partyAccountWriteSnapshot,
  withPartyEditHarness,
} from './platform-party-account-edit.test-support.ts';

function patchUrl(partyId: string, type: PartyType, tenantId?: string): string {
  return `/platform/parties/${partyId}?type=${type}${tenantId === undefined ? '' : `&tenantId=${tenantId}`}`;
}

function contactPath(partyId: string, memberId: string): string {
  return `/parties/${partyId}/contacts/${memberId}?type=owner`;
}

function partyRow(db: Db, id: string) {
  return onlyRow<{ updated_at: Date }>(db, 'SELECT * FROM parties WHERE id = $1', id);
}

function projectLink(db: Db, partyId: string) {
  return onlyRow(db, 'SELECT tenant_id, project_id, party_id FROM project_parties WHERE party_id = $1', partyId);
}

registerDatabaseSuite('平台参建单位资料编辑', (database) => {
  it('按显式甲公司编辑并脱敏，资料和结构化地区与公司接口响应一致', async () => {
    await withPartyEditHarness(database, 'edit_ok', async ({ app, db, logs, fixture }) => {
      const { a, b, platformToken, companyToken } = fixture;
      const authority = await createParty(db, tScope(a.tenantId), {
        type: 'authority',
        name: '（测试）甲主管部门',
        regionCodes: ['11'],
      });
      const project = await createProject(db, tScope(a.tenantId), {
        code: 'TEST-NEW-A',
        name: '（测试）甲公司新关联项目',
        startDate: '2026-01-01',
      });
      const phone = nextUniqueTestPhone();
      const bBefore = await partyRow(db, b.party.id);
      const bLinkBefore = await projectLink(db, b.party.id);
      const ownerPayload = {
        name: '  （测试）编辑后的甲建设单位  ',
        creditCode: '00000000000000000Y',
        region: '  （测试）甲地区  ',
        contactName: '  （测试）旧联系人文字  ',
        contactPhone: phone,
        remark: '  （测试）甲单位备注  ',
        projectIds: [project.id],
      };
      const authorityPayload = { name: '（测试）甲市主管部门', regionCodes: ['11', '1101'] };
      const platformPatch = async (partyId: string, type: PartyType, payload: object) => {
        const response = await app.inject({
          method: 'PATCH',
          url: patchUrl(partyId, type, a.tenantId),
          headers: headers(platformToken, b.tenantId),
          payload,
        });
        expect(response.statusCode).toBe(200);
        const body = response.json<{ updatedAt: string; [key: string]: unknown }>();
        expect(body.updatedAt).toBe((await partyRow(db, partyId)).updated_at.toISOString());
        return body;
      };
      const platformOwner = await platformPatch(a.party.id, 'owner', ownerPayload);
      expect(platformOwner).toMatchObject({
        id: a.party.id,
        tenantId: a.tenantId,
        type: 'owner',
        name: ownerPayload.name.trim(),
        creditCode: ownerPayload.creditCode,
        region: ownerPayload.region.trim(),
        contactName: ownerPayload.contactName.trim(),
        contactPhone: redactPhone(phone),
        remark: ownerPayload.remark.trim(),
        projectIds: [project.id],
        projectCount: 1,
        isActive: true,
      });
      expect(platformOwner.contactPhone).not.toBe(phone);
      expect(await projectLink(db, a.party.id)).toEqual({
        tenant_id: a.tenantId,
        party_id: a.party.id,
        project_id: project.id,
      });
      const platformAuthority = await platformPatch(authority.id, 'authority', authorityPayload);
      expect(platformAuthority).toMatchObject({
        regionCodes: ['11', '1101'],
        level: 2,
        regionPath: [{ code: '11', name: '北京市' }, { code: '1101', name: '市辖区' }],
        projectIds: [],
      });

      for (const { id, type, payload, expected } of [
        { id: a.party.id, type: 'owner', payload: ownerPayload, expected: platformOwner },
        { id: authority.id, type: 'authority', payload: authorityPayload, expected: platformAuthority },
      ]) {
        const response = await app.inject({
          method: 'PATCH',
          url: `/company/parties/${id}?type=${type}`,
          headers: headers(companyToken, a.tenantId),
          payload,
        });
        expect(response.statusCode).toBe(200);
        const { updatedAt, ...body } = response.json<{ updatedAt: string; [key: string]: unknown }>();
        expect(updatedAt).toBe((await partyRow(db, id)).updated_at.toISOString());
        expect({ ...body, updatedAt: expected.updatedAt }).toStrictEqual(expected);
      }

      expect(await partyRow(db, b.party.id)).toEqual(bBefore);
      expect(await projectLink(db, b.party.id)).toEqual(bLinkBefore);
      expect(logs.join('')).not.toContain(phone);
    });
  });

  it('资料错误与公司接口逐项对应，跨公司项目回滚整笔编辑', async () => {
    await withPartyEditHarness(database, 'edit_errors', async ({ app, db, fixture }) => {
      const { a, b, platformToken, companyToken } = fixture;
      const authority = await createParty(db, tScope(a.tenantId), {
        type: 'authority',
        name: '（测试）甲主管部门',
        regionCodes: ['11'],
      });
      const readState = () => Promise.all([
        partyRow(db, a.party.id),
        partyRow(db, b.party.id),
        partyRow(db, authority.id),
        projectLink(db, a.party.id),
        projectLink(db, b.party.id),
      ]);
      const before = await readState();
      const cases = [
        { party: a.party, payload: { creditCode: '（测试）格式错误' }, message: '统一社会信用代码须为 18 位数字或大写字母，不含 I、O、S、V、Z' },
        { party: a.party, payload: { creditCode: null }, message: '建设单位必须填写统一社会信用代码' },
        { party: a.party, payload: { contactPhone: '（测试）格式错误' }, message: '联系电话格式不正确' },
        { party: a.party, payload: { regionCodes: null }, message: '仅主管部门可设置地区路径' },
        { party: a.party, payload: { type: 'contractor' }, message: '参建单位类型不可修改' },
        { party: a.party, payload: { name: '' }, message: '有字段未填写或格式错误！' },
        { party: authority, payload: { level: 1 }, message: '不接受地区派生字段' },
        { party: authority, payload: { regionNames: [] }, message: '不接受地区派生字段' },
        { party: authority, payload: { regionPath: [] }, message: '不接受地区派生字段' },
        { party: authority, payload: { regionLevel: 1 }, message: '不接受地区派生字段' },
        { party: authority, payload: { regionCodes: ['11', '3101'] }, message: '地区省市区路径不正确' },
        { party: authority, payload: { projectIds: [a.project.id] }, message: '主管部门不能关联项目' },
        {
          party: a.party,
          payload: { name: '（测试）必须回滚', projectIds: [b.project.id] },
          message: '关联项目不存在或不属于当前公司',
          status: 404,
          code: ERROR_CODES.partyProjectInvalid,
        },
      ];
      for (const { party, payload, message, status = 400, code = ERROR_CODES.invalidRequest } of cases) {
        const platform = await app.inject({
          method: 'PATCH',
          url: patchUrl(party.id, party.type, a.tenantId),
          headers: headers(platformToken, b.tenantId),
          payload,
        });
        expectRouteError(platform, status, code, message);
        expect(await readState()).toEqual(before);
        const company = await app.inject({
          method: 'PATCH',
          url: `/company/parties/${party.id}?type=${party.type}`,
          headers: headers(companyToken, a.tenantId),
          payload,
        });
        expectRouteError(company, status, code, message);
        expect(await readState()).toEqual(before);
      }
    });
  });

  it('编辑单位的地区派生字段与公司侧同文案，修改类型优先拒绝', async () => {
    await withPartyEditHarness(database, 'derived_edit', async ({ app, fixture }) => {
      const { a, platformToken, companyToken } = fixture;
      for (const { payload, message } of [
        { payload: { level: 1 }, message: '不接受地区派生字段' },
        { payload: { level: 1, type: 'contractor' }, message: '参建单位类型不可修改' },
      ]) {
        const company = await app.inject({
          method: 'PATCH',
          url: `/company/parties/${a.party.id}?type=owner`,
          headers: headers(companyToken, a.tenantId),
          payload,
        });
        const platform = await app.inject({
          method: 'PATCH',
          url: patchUrl(a.party.id, 'owner', a.tenantId),
          headers: headers(platformToken),
          payload,
        });
        expectRouteError(company, 400, ERROR_CODES.invalidRequest, message);
        const error = company.json<{ code: string; message: string }>();
        expectRouteError(platform, company.statusCode, error.code, error.message);
      }
    });
  });

  it('多归属联系人不能跨公司改名，两侧读到的姓名不变', async () => {
    await withPartyEditHarness(database, 'shared_name', async ({ app, db, fixture }) => {
      const { a, b, companyToken, platformToken } = fixture;
      const secondMember = await addTenantMember(db, tScope(b.tenantId), {
        userId: a.contact.id,
        kind: 'external',
        partyId: b.party.id,
      });
      const url = `/company${contactPath(a.party.id, a.member.id)}`;
      const auth = headers(companyToken, a.tenantId);
      const phoneEdit = await app.inject({
        method: 'PATCH', url, headers: auth, payload: { phone: nextUniqueTestPhone() },
      });
      expectRouteError(
        phoneEdit, 409, ERROR_CODES.partyAccountProtected, '该账号不能修改联系电话，请联系平台管理员',
      );

      const name = '（测试）共享联系人新姓名';
      const nameEdit = await app.inject({ method: 'PATCH', url, headers: auth, payload: { name } });
      expectRouteError(
        nameEdit, phoneEdit.statusCode, ERROR_CODES.partyAccountProtected,
        '该账号不能修改姓名，请联系平台管理员',
      );
      const bothEdit = await app.inject({
        method: 'PATCH', url, headers: auth, payload: { name, phone: nextUniqueTestPhone() },
      });
      expectRouteError(
        bothEdit, phoneEdit.statusCode, ERROR_CODES.partyAccountProtected,
        '该账号不能修改姓名或联系电话，请联系平台管理员',
      );
      const otherNameEdit = await app.inject({
        method: 'PATCH',
        url: `/platform${contactPath(b.party.id, secondMember.id)}&tenantId=${b.tenantId}`,
        headers: headers(platformToken),
        payload: { name },
      });
      expectRouteError(
        otherNameEdit, phoneEdit.statusCode, ERROR_CODES.partyAccountProtected,
        '该账号不能修改姓名，请联系平台管理员',
      );

      await expect(db.transaction((tx) => updatePartyAccount(tx, tScope(a.tenantId), {
        partyId: a.party.id, type: 'owner', memberId: a.member.id, name,
      }))).rejects.toMatchObject({
        code: DATA_ERROR_CODES.permissionDenied,
        message: '该账号存在其他有效归属，本公司不能修改全局资料',
      });
      for (const memberId of [a.member.id, secondMember.id]) {
        const row = await onlyRow<{ display_name: string }>(db,
          `SELECT u.display_name FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.id = $1`,
          memberId,
        );
        expect(row.display_name).toBe(a.contact.displayName);
      }
    });
  });

  it('独占归属联系人改名成功，令牌版本和有效会话不变', async () => {
    await withPartyEditHarness(database, 'exclusive_name', async ({ app, db, fixture }) => {
      const { a, platformToken, contactToken } = fixture;
      const readUser = () => onlyRow<{ display_name: string; token_version: number }>(db,
        'SELECT display_name, token_version FROM users WHERE id = $1', a.contact.id,
      );
      const readSessions = () => db.query<{ id: string; expires_at: Date }>(
        `SELECT id, expires_at FROM auth_sessions
         WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW() ORDER BY id`,
        [a.contact.id],
      );
      const userBefore = await readUser();
      const { rows: sessionsBefore } = await readSessions();
      expect(sessionsBefore).toHaveLength(1);
      const name = '（测试）独占联系人新姓名';
      const response = await app.inject({
        method: 'PATCH',
        url: `/platform${contactPath(a.party.id, a.member.id)}&tenantId=${a.tenantId}`,
        headers: headers(platformToken),
        payload: { name },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<{ account: { name: string } }>().account.name).toBe(name);
      expect(await readUser()).toEqual({ display_name: name, token_version: userBefore.token_version });
      expect((await readSessions()).rows).toEqual(sessionsBefore);
      const me = await app.inject({ method: 'GET', url: '/auth/me', headers: headers(contactToken) });
      expect(me.statusCode).toBe(200);
    });
  });

  it('同时改名改号并提交跨公司项目时整笔编辑回滚', async () => {
    await withPartyEditHarness(database, 'contact_edit_rollback', async ({ app, db, fixture }) => {
      const { a, b, platformToken } = fixture;
      await addProjectMember(db, pScope(a.tenantId, a.project.id), {
        tenantMemberId: a.member.id, position: 'external',
      });
      const before = await partyAccountWriteSnapshot(db);
      const response = await app.inject({
        method: 'PATCH',
        url: `/platform${contactPath(a.party.id, a.member.id)}&tenantId=${a.tenantId}`,
        headers: headers(platformToken),
        payload: {
          name: '（测试）不应写入的联系人姓名',
          phone: nextUniqueTestPhone(),
          projectIds: [b.project.id],
          partyAccess: 5,
        },
      });
      expectRouteError(response, 404, ERROR_CODES.partyProjectInvalid);
      expect(await partyAccountWriteSnapshot(db)).toEqual(before);
    });
  });

  it('平台管理员联系人不能改名，原姓名不变', async () => {
    await withPartyEditHarness(database, 'platform_name', async ({ app, db, fixture }) => {
      const { a, platform, companyToken } = fixture;
      const scope = tScope(a.tenantId);
      const member = await addTenantMember(db, scope, {
        userId: platform.id, kind: 'external', partyId: a.party.id,
      });
      const name = '（测试）平台管理员新姓名';
      const response = await app.inject({
        method: 'PATCH',
        url: `/company${contactPath(a.party.id, member.id)}`,
        headers: headers(companyToken, a.tenantId),
        payload: { name },
      });
      expectRouteError(
        response, 409, ERROR_CODES.partyAccountProtected, '该账号不能修改姓名，请联系平台管理员',
      );
      await expect(db.transaction((tx) => updatePartyAccount(tx, scope, {
        partyId: a.party.id, type: 'owner', memberId: member.id, name,
      }))).rejects.toMatchObject({
        code: DATA_ERROR_CODES.permissionDenied,
        message: '该账号受保护，本公司不能修改全局资料',
      });
      const row = await onlyRow<{ display_name: string }>(db,
        'SELECT display_name FROM users WHERE id = $1', platform.id,
      );
      expect(row.display_name).toBe(platform.displayName);
    });
  });

  it('错租户、错类型、软删、isActive 与无权限请求都不写资料或状态', async () => {
    await withPartyEditHarness(database, 'edit_scope', async ({ app, db, fixture }) => {
      const { a, b, platformToken, companyToken, contactToken } = fixture;
      const deleted = await createParty(db, tScope(a.tenantId), {
        type: 'owner',
        name: '（测试）已软删单位',
      });
      await db.query('UPDATE parties SET is_active = FALSE, deleted_at = NOW() WHERE id = $1', [deleted.id]);
      const inactive = await createParty(db, tScope(b.tenantId), {
        type: 'owner',
        name: '（测试）停用公司单位',
      });
      const readState = () => Promise.all([
        partyRow(db, a.party.id),
        partyRow(db, b.party.id),
        partyRow(db, deleted.id),
        partyRow(db, inactive.id),
        projectLink(db, a.party.id),
        projectLink(db, b.party.id),
      ]);
      const before = await readState();
      const url = patchUrl(a.party.id, 'owner', a.tenantId);
      const payload = { name: '（测试）不应保存' };
      const patch = (target: string, auth: Record<string, string>, body: object = payload) =>
        app.inject({ method: 'PATCH', url: target, headers: auth, payload: body });
      for (const tenantId of [undefined, '非法公司ID']) {
        expectRouteError(await patch(patchUrl(a.party.id, 'owner', tenantId), headers(platformToken, a.tenantId)),
          400, ERROR_CODES.invalidRequest, '有字段未填写或格式错误！');
      }
      for (const badTarget of [
        patchUrl(b.party.id, 'owner', a.tenantId),
        patchUrl(a.party.id, 'contractor', a.tenantId),
        patchUrl(deleted.id, 'owner', a.tenantId),
        patchUrl(randomUUID(), 'owner', a.tenantId),
      ]) {
        expectRouteError(await patch(badTarget, headers(platformToken, b.tenantId)),
          404, ERROR_CODES.notFound, '该单位不存在');
      }
      for (const isActive of [true, false, null, '非法状态']) {
        expectRouteError(await patch(url, headers(platformToken), { ...payload, isActive }),
          400, ERROR_CODES.invalidRequest, '参建单位启停请用状态接口');
      }
      for (const auth of [
        headers(companyToken),
        headers(companyToken, a.tenantId),
        headers(contactToken, a.tenantId),
      ]) {
        expectRouteError(await patch(url, auth), 403, ERROR_CODES.forbidden);
      }
      expectRouteError(await patch(url, headers()), 401, ERROR_CODES.unauthenticated);

      await db.query('UPDATE tenants SET is_active = FALSE WHERE id = $1', [b.tenantId]);
      for (const target of [patchUrl(inactive.id, 'owner', b.tenantId), patchUrl(a.party.id, 'owner', randomUUID())]) {
        expectRouteError(await patch(target, headers(platformToken, a.tenantId)),
          404, ERROR_CODES.tenantNotFound, '公司不存在或已停用');
      }
      expect(await readState()).toEqual(before);
    });
  });
});
