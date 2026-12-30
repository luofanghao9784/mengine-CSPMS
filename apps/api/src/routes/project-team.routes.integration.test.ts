import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { buildApp } from '../app.ts';
import { deleteCompanyMember, setCompanyMemberActive, setCompanyMemberRole } from '../data/company-members.ts';
import { createDb, type Db } from '../data/db.ts';
import type { readProjectTeam } from '../data/project-team.ts';
import { tScope } from '../data/test-scope.ts';
import { MIGRATIONS_DIR } from '../db/commands.ts';
import { readMigrations } from '../db/migrations.ts';
import { createSchema, dropSchema, withSchema } from '../db/test-database.ts';
import { registerDatabaseSuite, runCli } from '../db/test-support.ts';
import { loadEnv } from '../env.ts';
import { ACCESS_TEST_PASSWORD, loginToken, seedAccessFixture, type AccessFixture } from './access-test-seed.ts';

type Team = Awaited<ReturnType<typeof readProjectTeam>>;
type App = ReturnType<typeof buildApp>['app'];

async function context(db: Db, app: App, fixture: AccessFixture) {
  const { tenantA, members, users } = fixture;
  const { tenantId, projectAId: pid, projectBId: dest } = tenantA;
  const { chiefProjectMemberId: chief, plainProjectMemberId: staff } = members;
  const login = (key: keyof typeof users) => loginToken(app, users[key].phone);
  const ownerToken = await loginToken(app, tenantA.ownerPhone);
  const chiefToken = await login('chief');
  const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'x-tenant-id': tenantId });
  const company = (url: string, method: 'GET'|'POST'|'PATCH'|'DELETE', payload?: object) =>
    app.inject({ method, url: '/company/projects/' + url, headers: auth(ownerToken), ...(payload && { payload }) });
  const get = (token = chiefToken, project = pid, page = 'team') =>
    app.inject({ method: 'GET', url: `/projects/${project}/${page}`, headers: auth(token) });
  const read = async (token = chiefToken, project = pid) => {
    const response = await get(token, project);
    expect(response.statusCode).toBe(200);
    return response.json<Team>();
  };
  const patch = (version: string, body: object, token = chiefToken, project = pid) =>
    app.inject({ method: 'PATCH', url: `/projects/${project}/team`, headers: auth(token), payload: { ...body, version } });
  const save = async (team: Team, change: object) => {
    const saved = await patch(team.version, change);
    expect(saved.statusCode).toBe(200);
    return saved.json<Team>();
  };
  const create = async () => save(await read(), newArea);
  const tenantMember = async (id: string) => {
    const result = await db.query<{id: string}>(
      'SELECT id FROM tenant_members WHERE tenant_id=$1 AND user_id=$2', [tenantId, id]);
    return result.rows[0]!.id;
  };
  return {
    db, app, fixture, tenantId, pid, dest, chief, staff, users, ownerToken, chiefToken,
    login, company, get, read, patch, save, create, tenantMember,
  };
}

const newArea = { action: 'area', name: '测试-甲区', areaId: null, specialties: ['土建', '机电'] };
const assign = (team: Team, leadId: string | null, assistantIds: string[] = [], index = 0) => ({
  action: 'assign', scopeId: team.areas[0]!.scopes[index]!.id, leadId, assistantIds,
});

registerDatabaseSuite('项目团队名单、范围、人员联动和权限', ({ config }) => {
  async function run(
    tag: string,
    check: (ctx: Awaited<ReturnType<typeof context>>) => Promise<void>,
    beforeTeam?: readonly { sql: string }[],
  ) {
    const schema = `${config.schema}_team_${tag}`;
    const url = withSchema(config.migrationUrl, schema);
    try {
      if (beforeTeam) await createSchema(config.migrationUrl, schema);
      else expect((await runCli(['migrate'], { DATABASE_URL: url })).code).toBe(0);
      const db = createDb(url);
      const handle = buildApp({
        env: loadEnv({ APP_ENV: 'test', PORT: '3100', TOKEN_SECRET: randomUUID() }),
        db, sink: { write: () => undefined },
      });
      try {
        if (beforeTeam) for (const migration of beforeTeam) await db.query(migration.sql);
        await handle.app.ready();
        await check(await context(db, handle.app, await seedAccessFixture(db)));
      } finally {
        await handle.app.close();
        await handle.database.close();
        await db.close();
      }
    } finally {
      await dropSchema(config.migrationUrl, schema);
    }
  }

  it('仅返回本项目有效监理成员，按实际在任总监、公司身份和客户端分别校验读写', () =>
    run('roles', async ({ read, ownerToken, login, get, patch, chief, staff, dest, fixture, db, app, users, tenantId, pid, tenantMember }) => {
      const team = await read();
      expect(team.summary).toEqual({ memberCount: 5, requiredCount: 0, vacantCount: 0, reviewCount: 0 });
      expect(team.meId).toBe(chief);
      expect(team.canManage).toBe(true);
      expect(team.members[0]).toEqual({ id: chief, position: 'chief_supervisor', name: '测试-总监（演示）' });
      expect(team.members.map((m) => m.position).sort()).toEqual([
        'chief_supervisor', 'inspector', 'inspector', 'prof_supervisor', 'safety_supervisor',
      ]);
      for (const member of team.members) expect(Object.keys(member).sort()).toEqual(['id', 'name', 'position']);
      expect((await read(ownerToken)).meId).toBeNull();
      const ordinary = await login('plainUser');
      expect((await read(ordinary)).meId).toBe(staff);
      const mobile = await app.inject({ method: 'POST', url: '/auth/login', payload: {
        phone: users.plainUser.phone, password: ACCESS_TEST_PASSWORD, wechat: true,
      } });
      expect(mobile.statusCode).toBe(200);
      for (const token of [ownerToken, ordinary, await login('readonlyInspector'), mobile.json<{token:string}>().token]) {
        const teamReadOnly = await read(token);
        expect(teamReadOnly.canManage).toBe(false);
        expect(teamReadOnly).not.toHaveProperty('candidates');
        for (const body of [
          { action: 'removeMember', memberId: staff },
          { action: 'specialty', specialtyId: null, name: '测试-拒绝', areaIds: [] },
        ]) {
          const result = await app.inject({ method: 'POST', url: `/projects/${pid}/team`,
            headers: { authorization: 'Bearer ' + token, 'x-tenant-id': tenantId }, payload: { ...body, version: teamReadOnly.version } });
          expect(result.statusCode).toBe(403);
        }
        expect((await patch(teamReadOnly.version, newArea, token)).statusCode).toBe(403);
      }
      for (const key of ['extOwner', 'extContractor', 'specialUser', 'otherTenantAdmin'] as const) {
        const token = await login(key);
        expect((await get(token)).statusCode).toBe(403);
        expect((await patch(team.version, newArea, token)).statusCode).toBe(403);
      }
      const externalHome = await get(await login('extOwner'), pid, 'home');
      expect(externalHome.statusCode).toBe(200);
      expect(externalHome.json()).not.toHaveProperty('teamSummary');
      for (const project of [dest, fixture.tenantB.projectId]) {
        expect((await get(ordinary, project)).statusCode).toBe(403);
        expect((await patch(team.version, newArea, ordinary, project)).statusCode).toBe(403);
      }
      await setCompanyMemberRole(db, tScope(tenantId), await tenantMember(users.chief.id), 'company_readonly');
      const blocked = await read();
      expect(blocked.canManage).toBe(false);
      expect((await patch(team.version, newArea)).statusCode).toBe(403);
      expect((await read(ownerToken)).areas).toEqual([]);
    }));

  it('专业按项目导入，独立维护并保留原分工，删除后区域仍在', async () => {
    const migrations = await readMigrations(MIGRATIONS_DIR);
    const upgrade = migrations.find((item) => item.name === '20261231070000_project_team_specialties')!;
    await run('catalog', async ({ db, tenantId, pid, read, save, patch, staff }) => {
      await db.query(`WITH a AS (
        INSERT INTO project_team_areas (tenant_id,project_id,name) VALUES ($1,$2,'测试-旧区') RETURNING id)
        INSERT INTO project_team_scopes (tenant_id,project_id,area_id,specialty) SELECT $1,$2,id,'测试-旧专业' FROM a`,
        [tenantId, pid]);
      await db.query(upgrade.sql);
      const initial = await read();
      expect(initial.catalog?.map((item) => item.name)).toEqual(['测试-旧专业']);
      const first = await save(initial, assign(initial, staff));
      const second = await save(first, { ...newArea, specialties: [] });
      const create = { action: 'specialty', specialtyId: null, name: '测试-独立', areaIds: [] };
      const third = await save(second, create);
      expect(third.summary.requiredCount).toBe(1);
      const specialtyId = third.catalog![0]!.id;
      const edit = { ...create, specialtyId, name: '测试-改名', areaIds: third.areas.map((a) => a.id) };
      for (const body of [create, { ...edit, specialtyId: randomUUID() }, { ...edit, areaIds: [randomUUID()] },
        { action: 'removeSpecialty', specialtyId: randomUUID() }]) {
        expect((await patch(third.version, body)).statusCode).toBe(400);
      }
      expect((await read()).version).toBe(third.version);
      const renamed = await save(third, edit);
      expect(renamed.areas[0]!.scopes).toEqual([{ ...first.areas[0]!.scopes[0], specialty: edit.name }]);
      expect(renamed.areas[1]!.scopes[0]!.specialty).toBe(edit.name);
      const reduced = await save(renamed, { ...edit, areaIds: [edit.areaIds[0]] });
      expect(reduced.areas[1]!.scopes).toEqual([]);
      expect(reduced.areas[0]!.scopes[0]!.leadId).toBe(staff);
      await save(reduced, { action: 'removeSpecialty', specialtyId });
      const final = await read();
      expect(final.catalog?.map((item) => item.name)).toEqual(['测试-独立']);
      expect(final.areas.map((a) => a.scopes)).toEqual([[], []]);
      expect(final.summary.requiredCount).toBe(0);
      expect((await db.query('SELECT ended_at IS NOT NULL AS ended FROM project_team_assignments WHERE project_id=$1',
        [pid])).rows).toEqual([{ ended: true }]);
    }, migrations.filter((item) => item.name < upgrade.name));
  });

  it('小程序总监从公司加人，网页改岗和移出同步公司名单及项目访问权限', () =>
    run('manage', async ({ app, tenantId, pid, read, save, get, patch, create, login, tenantMember, users, chief, company, db, fixture }) => {
      const mobile = await app.inject({ method: 'POST', url: '/auth/login', payload: {
        phone: users.chief.phone, password: ACCESS_TEST_PASSWORD, wechat: true,
      } });
      const token = mobile.json<{token:string}>().token;
      const team = await create();
      expect((await read(token)).canManage).toBe(true);
      const tenantMemberId = await tenantMember(users.specialUser.id);
      expect(Object.keys(team.candidates!.find((m) => m.id === tenantMemberId)!).sort()).toEqual(['id', 'name']);
      const add = { action: 'addMember', tenantMemberId, position: 'inspector' };
      const foreign = await db.query<{id:string}>('SELECT id FROM tenant_members WHERE tenant_id=$1 LIMIT 1', [fixture.tenantB.tenantId]);
      for (const id of [foreign.rows[0]!.id, await tenantMember(users.extOwner.id), await tenantMember(users.plainUser.id)]) {
        expect((await patch(team.version, { ...add, tenantMemberId: id })).statusCode).toBe(400);
      }
      for (const memberId of [chief, randomUUID()]) {
        expect((await patch(team.version, { action: 'removeMember', memberId })).statusCode).toBe(400);
        expect((await patch(team.version, { action: 'position', memberId, position: 'inspector' })).statusCode).toBe(400);
      }
      expect((await read()).version).toBe(team.version);
      const result = await app.inject({ method: 'POST', url: `/projects/${pid}/team`,
        headers: { authorization: 'Bearer ' + token, 'x-tenant-id': tenantId }, payload: { ...add, version: team.version } });
      expect(result.statusCode).toBe(200);
      const joined = await read();
      expect(joined.candidates!.some((m) => m.id === tenantMemberId)).toBe(false);
      const user = await login('specialUser');
      const memberId = (await read(user)).meId!;
      const filled = await save(joined, assign(joined, memberId, [chief]));
      const changed = await save(filled, { action: 'position', memberId, position: 'prof_supervisor' });
      expect(changed.summary.reviewCount).toBe(1);
      const roster = async () => (await company(pid + '/staff', 'GET')).json<{staff:{id:string;position:string}[]}>().staff;
      expect((await roster()).find((m) => m.id === memberId)?.position).toBe('prof_supervisor');
      const removed = await save(changed, { action: 'removeMember', memberId });
      expect((await roster()).some((m) => m.id === memberId)).toBe(false);
      expect((await get(user)).statusCode).toBe(403);
      expect(removed.areas[0]!.scopes[0]).toMatchObject({ leadId: null, assistantIds: [chief] });
      const restored = await save(removed, add);
      expect(restored.members.find((m) => m.id === memberId)?.position).toBe('inspector');
      expect((await read(user)).areas[0]!.scopes[0]!.leadId).toBeNull();
    }));

  it('并发写入保留一份最新结果，拒绝跨项目候选，移除专业与停用区域都保留历史', () =>
    run('changes', async ({ read, patch, save, create, ownerToken, staff, chief, dest, db, pid }) => {
      const empty = await create();
      expect(empty.summary.vacantCount).toBe(2);
      const foreign = (await read(ownerToken, dest)).members[0]!.id;
      for (const invalid of [
        assign(empty, foreign), assign(empty, staff, [staff]), assign(empty, chief, [foreign]),
        { ...newArea, areaId: randomUUID() }, { ...newArea, name: '全项目' }, { ...newArea, projectId: dest },
      ]) expect((await patch(empty.version, invalid)).statusCode).toBe(400);
      expect((await read()).areas).toEqual(empty.areas);
      const results = await Promise.all([staff, chief].map((id) => patch(empty.version, assign(empty, id))));
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      const current = await read();
      const winner = results[0]!.statusCode === 200 ? staff : chief;
      expect(current.areas[0]!.scopes[0]!.leadId).toBe(winner);
      const filled = await save(current, assign(current, staff, [chief], 1));
      const modified = await save(filled, { ...newArea, areaId: filled.areas[0]!.id, specialties: ['土建', '安全'] });
      expect(modified.areas[0]!.scopes.map((s) => [s.specialty, s.leadId])).toEqual([['土建', winner], ['安全', null]]);
      const ended = await save(modified, { action: 'retire', areaId: modified.areas[0]!.id });
      expect(ended.areas).toEqual([]);
      expect((await read()).summary.requiredCount).toBe(0);
      const history = await db.query<{ ended: boolean }>(
        'SELECT ended_at IS NOT NULL AS ended FROM project_team_assignments WHERE project_id=$1', [pid]);
      expect(history.rows).toEqual([{ ended: true }, { ended: true }, { ended: true }]);
    }));

  it('改岗后复核，兼任和调动失败不影响原分工，成功调出和重新派驻不会复活旧分工', () =>
    run('transfer', async ({ create, save, read, get, patch, login, staff, chief, ownerToken, company, pid, dest, users, tenantMember }) => {
      const team = await create();
      const plain = await login('plainUser');
      const before = await save(team, assign(team, staff, [chief]));
      const filled = await save(before, assign(before, chief, [staff], 1));
      const path = `${pid}/staff/${staff}`;
      const position = 'inspector';
      const target = { position, tenantMemberId: await tenantMember(users.plainUser.id) };
      const transfer = { position, destinationProjectId: dest };
      const staffList = await company(`${pid}/staff`, 'GET');
      expect(staffList.json<{staff: {id:string; teamImpact?:object}[]}>().staff.find((m) => m.id === staff)?.teamImpact)
        .toEqual({ lead: 1, assist: 1 });
      expect((await company(path, 'PATCH', { position })).statusCode).toBe(200);
      const review = await read();
      expect(review.summary.reviewCount).toBe(2);
      expect((await patch(filled.version, assign(filled, chief))).statusCode).toBe(409);
      const checked = await save(review, assign(review, staff, [chief]));
      expect(checked.summary.reviewCount).toBe(1);
      expect(checked.areas[0]!.scopes[0]!.needsReview).toBe(false);
      expect((await company(`${dest}/staff`, 'POST', target)).statusCode).toBe(201);
      const destination = await read(plain, dest);
      expect(destination.areas).toEqual([]);
      expect((await company(path, 'PATCH', transfer)).statusCode).toBe(409);
      expect((await read()).areas).toEqual(checked.areas);
      expect((await read(plain, dest)).members).toEqual(destination.members);
      expect((await company(`${dest}/staff/${destination.meId}`, 'DELETE')).statusCode).toBe(204);
      expect((await company(path, 'PATCH', transfer)).statusCode).toBe(200);
      const after = await read();
      expect(after.summary).toEqual({ memberCount: 4, requiredCount: 2, vacantCount: 1, reviewCount: 0 });
      expect(after.areas[0]!.scopes.map((s) => [s.leadId, s.assistantIds])).toEqual([[null, [chief]], [chief, []]]);
      expect((await get(plain)).statusCode).toBe(403);
      expect((await read(plain, dest)).areas).toEqual([]);
      const home = await get(ownerToken, pid, 'home');
      expect(home.statusCode).toBe(200);
      expect(home.json<{teamSummary: Team['summary']}>().teamSummary).toEqual(after.summary);
      expect((await company(`${pid}/staff`, 'POST', target)).statusCode).toBe(201);
      const restored = await read(plain);
      expect(restored.meId).toBe(staff);
      expect(restored.areas).toEqual(after.areas);
      expect(restored.summary.memberCount).toBe(5);
      expect((await patch(checked.version, assign(checked, staff))).statusCode).toBe(409);
    }));

  it('换总监撤销旧权限，保留其他人协作，新总监可接手，撤下后由公司只读查看', () =>
    run('chief', async ({ create, save, company, get, patch, read, ownerToken, chief, staff, pid, fixture, tenantMember }) => {
      const team = await create();
      const filled = await save(team, assign(team, chief, [staff]));
      const chiefMemberId = await tenantMember(fixture.tenantA.ownerUserId);
      expect((await company(pid, 'PATCH', { chiefMemberId })).statusCode).toBe(200);
      expect((await get()).statusCode).toBe(403);
      expect((await patch(filled.version, assign(filled, staff))).statusCode).toBe(403);
      const successor = await read(ownerToken);
      expect(successor.canManage).toBe(true);
      expect(successor.areas[0]!.scopes[0]).toMatchObject({ leadId: null, assistantIds: [staff] });
      expect((await patch(successor.version, assign(successor, staff), ownerToken)).statusCode).toBe(200);
      expect((await company(pid, 'PATCH', { chiefMemberId: null })).statusCode).toBe(200);
      const none = await read(ownerToken);
      expect(none.canManage).toBe(false);
      expect(none.members.filter((m) => m.position === 'chief_supervisor')).toEqual([]);
      expect(none.areas[0]!.scopes[0]!.leadId).toBe(staff);
    }));

  it('在任职解除后回滚事务不释放主责，删除公司成员则正式释放且保留协作', () =>
    run('rollback', async ({ db, create, read, save, staff, chief, users, tenantMember, tenantId, pid }) => {
      const team = await create();
      const filled = await save(team, assign(team, staff, [chief]));
      const active = `SELECT duty FROM project_team_assignments
        WHERE tenant_id=$1 AND project_id=$2 AND project_member_id=$3 AND ended_at IS NULL`;
      const args = [tenantId, pid, staff];
      await expect(db.transaction(async (tx) => {
        await tx.query('UPDATE project_members SET is_active=false WHERE tenant_id=$1 AND project_id=$2 AND id=$3', args);
        expect((await tx.query(active, args)).rows).toEqual([]);
        throw new Error('测试-撤销本次调出');
      })).rejects.toThrow('测试-撤销本次调出');
      expect((await db.query(active, args)).rows).toEqual([{ duty: 'lead' }]);
      expect((await read()).areas).toEqual(filled.areas);
      await deleteCompanyMember(db, tScope(tenantId), await tenantMember(users.plainUser.id));
      expect((await db.query(active, args)).rows).toEqual([]);
      const removed = await read();
      expect(removed.members.map((item) => item.id)).not.toContain(staff);
      expect(removed.areas[0]!.scopes[0]).toMatchObject({ leadId: null, assistantIds: [chief] });
    }));

  it('上线前的项目能正常结束，升级后只读查看名单，不虚构历史分工或快照', async () => {
    const migrations = await readMigrations(MIGRATIONS_DIR);
    const upgrade = migrations.find((item) => item.name === '20261231065000_project_team')!;
    await run('upgrade', async ({ db, company, read, pid, tenantId }) => {
      for (const to of ['closing', 'closed']) {
        const response = await company(`${pid}/transitions`, 'POST', { to });
        expect(response.statusCode).toBe(200);
        expect(response.json<{ project: { status: string } }>().project.status).toBe(to);
      }
      for (const migration of migrations.filter((item) => item.name >= upgrade.name)) await db.query(migration.sql);
      const historical = await read();
      expect(historical.snapshot).toBe(false);
      expect(historical.canManage).toBe(false);
      expect(historical.areas).toEqual([]);
      expect(historical.summary).toEqual({ memberCount: 5, requiredCount: 0, vacantCount: 0, reviewCount: 0 });
      expect((await db.query('SELECT id FROM project_team_snapshots WHERE tenant_id=$1 AND project_id=$2',
        [tenantId, pid])).rows).toEqual([]);
    }, migrations.filter((item) => item.name < upgrade.name));
  });

  it('项目结束留存名单和分工，停用人员后快照不变，重启和重新派入均不会恢复旧主责', () =>
    run('close', async ({ db, create, read, get, patch, save, staff, users, tenantMember, tenantId, company, pid, ownerToken }) => {
      const transition = async (to: string) => {
        const response = await company(`${pid}/transitions`, 'POST', { to });
        expect(response.statusCode).toBe(200);
        expect(response.json<{project:{status:string}}>().project.status).toBe(to);
      };
      await transition('closing');
      const team = await create();
      const filled = await save(team, assign(team, staff));
      await transition('closed');
      const closed = await read();
      expect(closed.snapshot).toBe(true);
      expect(closed.canManage).toBe(false);
      expect((await patch(filled.version, assign(filled, null))).statusCode).toBe(409);
      const memberId = await tenantMember(users.plainUser.id);
      await setCompanyMemberActive(db, tScope(tenantId), memberId, false);
      expect((await read(ownerToken)).members).toEqual(filled.members);
      expect((await read()).areas).toEqual(filled.areas);
      expect((await get(ownerToken, pid, 'home')).json<{teamSummary: Team['summary']}>().teamSummary).toEqual(filled.summary);
      await transition('in_progress');
      const reopened = await read();
      expect(reopened.snapshot).toBe(false);
      expect(reopened.canManage).toBe(true);
      expect(reopened.summary).toEqual({ memberCount: 4, requiredCount: 2, vacantCount: 2, reviewCount: 0 });
      await setCompanyMemberActive(db, tScope(tenantId), memberId, true);
      expect((await read()).summary.memberCount).toBe(4);
      expect((await company(`${pid}/staff`, 'POST', { tenantMemberId: memberId, position: 'inspector' })).statusCode).toBe(201);
      expect((await read()).areas[0]!.scopes[0]!.leadId).toBeNull();
    }));
});
