import { expect, it, vi } from 'vitest';
import { HAZARD_TYPES } from '../data/hazard-catalog.ts';
import { registerDatabaseSuite } from '../db/test-support.ts';
import { loadEnv } from '../env.ts';
import { BUSINESS_TOOLS, type BusinessTool } from '../xiaomeng/catalog.ts';
import { completeWorkflow, makePlan } from '../xiaomeng/tools.ts';
import { loginToken, seedAccessFixture } from './access-test-seed.ts';
import { withPartyAccountApp } from './platform-party-account-edit.test-support.ts';

it('模型只能选择已授权工具，不能指定请求地址、项目或代替用户确认', () => {
  const allowed = BUSINESS_TOOLS.filter((item) => item.id === 'platform_user_enable');
  expect(makePlan(allowed, { name: 'tenant_delete', arguments: '{}' })).toBeNull();
  expect(makePlan(allowed, { name: 'platform_user_enable', arguments: '无效参数' })).toBeNull();
  expect(makePlan(allowed, {
    name: 'platform_user_enable',
    arguments: JSON.stringify({ confirmation: true, confirmEnableAccount: true, path: '/auth/logout', pid: '测试' }),
  })).toEqual({ id: 'platform_user_enable', args: {} });
  expect(makePlan(allowed, { name: 'platform_user_enable', arguments: '{"rowNumber":0}' }, true)).toBeNull();
  expect(makePlan(allowed, {
    name: 'platform_user_enable', arguments: '{"rowNumber":2,"confirmEnableAccount":true}',
  }, true)).toEqual({ id: 'platform_user_enable', args: {}, rowNumber: 2 });
  expect(makePlan(BUSINESS_TOOLS, {
    name: 'record_create', arguments: '{"subType":"progress","content":{"progress":{"workName":"测试-绑扎"}}}',
  }, true)).toEqual({ id: 'record_create', args: { subType: 'progress', content: { workName: '测试-绑扎' } } });
});

it('删除单位时去掉模型重复的同一详情，保留明确回查与不同对象的查询', () => {
  const query = { id: 'platform_party_detail', args: { type: 'contractor', partyId: '测试甲' } };
  const remove = { id: 'platform_party_delete', args: query.args };
  const repeated = { id: query.id, args: { type: 'contractor' } };
  const other = { id: query.id, args: { type: 'contractor', partyId: '测试乙' } };
  const text = '先查询测试甲施工单位详情，再删除该单位';
  const tools = [...BUSINESS_TOOLS];
  expect(completeWorkflow(tools, [query, remove, repeated], text)).toEqual([query, remove]);
  expect(completeWorkflow(tools, [query, remove, query], text + '，最后回查详情')).toEqual([query, remove, query]);
  expect(completeWorkflow(tools, [query, remove, other], text + '，查看测试乙')).toEqual([query, remove, other]);
});

it('危大工程仅按同一类别下唯一的完整原文恢复字典条目和超危大标志', () => {
  const category = HAZARD_TYPES[0]!;
  const item = category.children[2]!;
  const text = item.value.replace(/\s/gu, '').replaceAll('(', '（').replaceAll(')', '）');
  const args = { category: category.value, content: text, isSuperDanger: false };
  for (const name of ['hazard_create', 'hazard_edit']) {
    const call = { name, arguments: JSON.stringify(args) };
    expect(makePlan(BUSINESS_TOOLS, call, true, text)?.args).toEqual({
      category: category.value, content: item.value, isSuperDanger: true,
    });
    expect(makePlan(BUSINESS_TOOLS, call, true, text + category.children[0]!.value)?.args).toEqual(args);
    expect(makePlan(BUSINESS_TOOLS, call, true, '开挖深度')?.args).toEqual(args);
  }
});

it('模型只返回前置查询时，仅补足明确要求且当前有权办理的步骤', () => {
  const source = { id: 'report_source', args: { kind: 'weekly', from: '2026-05-04', to: '2026-05-10' } };
  const request = '查已通过的每日记录，整理为周报并暂存，最后回查详情';
  const allowed = BUSINESS_TOOLS.filter((tool) => ['report_source', 'weekly_create', 'weekly_detail'].includes(tool.id));
  expect(completeWorkflow(allowed, [source], request)).toEqual([
    source, { id: 'weekly_create', args: { action: 'draft' } }, { id: 'weekly_detail', args: {} },
  ]);
  expect(completeWorkflow(allowed.filter((tool) => tool.id !== 'weekly_create'), [source], request)).toBeNull();
  expect(completeWorkflow(allowed, [source], '汇总每日记录供周报参考，不要暂存')).toEqual([source]);
  const members = { id: 'members', args: { name: '测试成员' } };
  expect(completeWorkflow([...BUSINESS_TOOLS], [members], '查公司成员，把其中一位的角色改成只读用户，最后回查')).toEqual([
    members, { id: 'member_role', args: { roleCode: 'company_readonly' } }, { id: 'member_detail', args: {} },
  ]);
  const ledger = { id: 'ledger_records', args: { code: 'side_station' } };
  expect(completeWorkflow([...BUSINESS_TOOLS], [ledger], '查询质量旁站台账，再生成Excel归档并回查')).toEqual([
    ledger, { id: 'ledger_archive', args: {} }, { id: 'archive_files', args: {} },
  ]);
});

it('补全资料不能代选角色、编造项目授权或把公司类型当作名称', () => {
  const user = {
    name: 'platform_user_create',
    arguments: JSON.stringify({ name: '测试甲', roleCode: 'company_special' }),
  };
  expect(makePlan(BUSINESS_TOOLS, user, true, '姓名为测试甲')).toEqual({
    id: 'platform_user_create', args: { name: '测试甲' },
  });
  expect(makePlan(BUSINESS_TOOLS, user, true, '角色选特殊用户')?.args.roleCode).toBe('company_special');
  const contact = { name: 'contact_edit', arguments: JSON.stringify({ projectIds: ['测试项目甲'] }) };
  expect(makePlan(BUSINESS_TOOLS, contact, true, '修改可访问的项目')?.args).toEqual({});
  expect(makePlan(BUSINESS_TOOLS, contact, true, '仅授权测试项目甲')?.args.projectIds).toEqual(['测试项目甲']);
  const company = { name: 'tenant_create', arguments: JSON.stringify({ name: '测试监理公司' }) };
  expect(makePlan(BUSINESS_TOOLS, company, true, '新建一家测试监理公司')?.args).toEqual({});
  expect(makePlan(BUSINESS_TOOLS, company, true, '名称为测试监理公司')?.args.name).toBe('测试监理公司');
});

registerDatabaseSuite('小梦业务工具权限', (database) => {
  it('工具对应真实路由，平台、公司和项目不同身份只能查看和调用自己范围的业务', async () => {
    const env = loadEnv({ APP_ENV: 'test', PORT: '3100', TOKEN_SECRET: '测试-小梦-'.repeat(12) });
    await withPartyAccountApp(database, 'xiaomeng', env, async ({ app, db }) => {
      const ids = new Set<string>();
      for (const tool of BUSINESS_TOOLS) {
        expect(app.hasRoute({ method: tool.method, url: tool.path }), tool.id).toBe(true);
        expect(ids.has(tool.id), tool.id).toBe(false);
        ids.add(tool.id);
        const read = tool.method === 'GET' || ['archive_analyze', 'archive_batch'].includes(tool.id);
        expect(tool.kind, tool.id).toBe(read ? 'query' : 'operation');
      }
      const { users, tenantA, tenantB } = await seedAccessFixture(db);
      const session = async (phone: string) => ({ authorization: `Bearer ${await loginToken(app, phone)}` });
      const platform = await session(users.platformAdmin.phone);
      const admin = await session(tenantA.ownerPhone);
      const chief = await session(users.chief.phone);
      const prof = await session(users.plainUser.phone);
      const contractor = await session(users.extContractor.phone);
      const catalog = async (headers: typeof admin, query: string) => {
        const reply = await app.inject({ method: 'GET', url: `/xiaomeng/tools?${query}`, headers });
        expect(reply.statusCode).toBe(200);
        return reply.json<{ tools: BusinessTool[] }>().tools.map((tool) => tool.id);
      };

      const company = `scope=tenant&id=${tenantA.tenantId}`;
      const project = `scope=project&id=${tenantA.projectAId}`;
      expect(await catalog(platform, 'scope=platform')).toContain('tenant_create');
      expect(await catalog(admin, company)).toContain('member_create');
      expect(await catalog(admin, company)).toContain('project_create');
      const platformTools = await catalog(platform, 'scope=platform');
      expect(platformTools).toContain('platform_fees');
      for (const tool of ['project_create', 'platform_tasks', 'platform_queue', 'platform_decide', 'project_transition']) {
        expect(platformTools).not.toContain(tool);
      }
      expect(await catalog(prof, company)).not.toContain('project_create');
      expect(await catalog(chief, project)).not.toContain('project_create');
      expect(await catalog(prof, company)).not.toContain('member_create');
      expect(await catalog(chief, project)).toContain('pending');
      expect(await catalog(chief, project)).not.toContain('received_download');
      expect(await catalog(contractor, project)).toContain('received_download');
      expect(await catalog(prof, project)).not.toContain('pending');
      expect((await app.inject({ url: '/xiaomeng/tools?scope=platform', headers: admin })).statusCode).toBe(403);
      expect((await app.inject({ url: `/xiaomeng/tools?scope=project&id=${tenantB.projectId}`, headers: prof })).statusCode).toBe(403);
      expect((await app.inject({ url: `/xiaomeng/tools?${company}` })).statusCode).toBe(401);

      const pending = `/projects/${tenantA.projectAId}/approvals/pending?targetType=daily_record`;
      expect((await app.inject({ url: pending, headers: chief })).statusCode).toBe(200);
      expect((await app.inject({ url: pending, headers: prof })).statusCode).toBe(403);
      const members = { ...prof, 'x-tenant-id': tenantA.tenantId };
      expect((await app.inject({ method: 'POST', url: '/company/members', headers: members, payload: {} })).statusCode).toBe(403);
      expect((await app.inject({ url: '/platform/tenants', headers: platform })).statusCode).toBe(200);
      expect((await app.inject({ url: '/platform/tenants', headers: admin })).statusCode).toBe(403);
    });
  });

  it('回查只对有权的本人及当前项目开放，不能跨项目、跨账号或指定任意操作', async () => {
    const env = loadEnv({ APP_ENV: 'test', PORT: '3100', TOKEN_SECRET: '测试-小梦-'.repeat(12) });
    await withPartyAccountApp(database, 'xiaomeng_verification', env, async ({ app, db }) => {
      const { users, tenantA, tenantB } = await seedAccessFixture(db);
      const chief = { authorization: `Bearer ${await loginToken(app, users.chief.phone)}` };
      const admin = { authorization: `Bearer ${await loginToken(app, tenantA.ownerPhone)}` };
      const user = { authorization: `Bearer ${await loginToken(app, users.plainUser.phone)}` };
      // 新项目默认进行中。先结束再重启，验证同一总监的写操作回查随项目状态收放。
      for (const to of ['closing', 'closed']) {
        const transition = await app.inject({
          method: 'POST', url: `/company/projects/${tenantA.projectAId}/transitions`,
          headers: { ...admin, 'x-tenant-id': tenantA.tenantId }, payload: { to },
        });
        expect(transition.statusCode).toBe(200);
        expect(transition.json().project.status).toBe(to);
      }
      const projectCheck = `/xiaomeng/verification?scope=project&workspaceId=${tenantA.projectAId}&operation=records_delete&ids=${tenantA.projectAId}`;
      expect((await app.inject({ url: projectCheck, headers: chief })).statusCode).toBe(403);
      const start = await app.inject({
        method: 'POST', url: `/company/projects/${tenantA.projectAId}/transitions`,
        headers: { ...admin, 'x-tenant-id': tenantA.tenantId }, payload: { to: 'in_progress' },
      });
      expect(start.statusCode).toBe(200);
      const result = await app.inject({ url: projectCheck, headers: chief });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toEqual({ remaining: 0 });
      expect((await app.inject({ url: projectCheck })).statusCode).toBe(401);
      expect((await app.inject({
        url: projectCheck.replace(tenantA.projectAId, tenantB.projectId), headers: chief,
      })).statusCode).toBe(403);
      expect((await app.inject({
        url: projectCheck.replace('records_delete', 'member_reset'), headers: chief,
      })).statusCode).toBe(403);
      expect((await app.inject({
        url: projectCheck.replace('records_delete', 'unknown'), headers: chief,
      })).statusCode).toBe(400);

      const member = await db.query<{ id: string }>(
        'SELECT id FROM tenant_members WHERE tenant_id=$1 AND user_id=$2', [tenantA.tenantId, users.plainUser.id],
      );
      const memberId = member.rows[0]!.id;
      const companyCheck = `/xiaomeng/verification?scope=tenant&workspaceId=${tenantA.tenantId}&operation=member_reset&ids=${memberId}`;
      expect((await app.inject({ url: companyCheck, headers: user })).statusCode).toBe(403);
      const before = await app.inject({ url: companyCheck, headers: admin });
      expect(before.statusCode).toBe(200);
      expect(before.json()).toEqual({ marker: null });
      const reset = await app.inject({
        url: `/company/members/${memberId}/reset-password`, method: 'POST',
        headers: { ...admin, 'x-tenant-id': tenantA.tenantId },
      });
      expect(reset.statusCode).toBe(200);
      const after = await app.inject({ url: companyCheck, headers: admin });
      const events = await db.query<{ id: string }>(
        `SELECT id FROM auth_events WHERE actor_user_id=$1 AND target_user_id=$2 AND event_type='password_reset'`,
        [tenantA.ownerUserId, users.plainUser.id],
      );
      expect(events.rows).toHaveLength(1);
      expect(after.json()).toEqual({ marker: events.rows[0]!.id });
      expect(after.headers['cache-control']).toBe('no-store');
    });
  });

  it('普通对话可以继续补充现场信息，只能建议当前项目已授权的工具', async () => {
    const env = loadEnv({ APP_ENV: 'test', PORT: '3100', TOKEN_SECRET: '测试-小梦-'.repeat(12) });
    await withPartyAccountApp(database, 'xiaomeng_chat', env, async ({ app, db }) => {
      const { users, tenantA } = await seedAccessFixture(db);
      const workspace = { scope: 'project', id: tenantA.projectAId };
      const admin = { authorization: `Bearer ${await loginToken(app, tenantA.ownerPhone)}` };
      const project = await app.inject({
        url: `/company/projects/${tenantA.projectAId}`, headers: { ...admin, 'x-tenant-id': tenantA.tenantId },
      });
      expect(project.statusCode).toBe(200);
      expect(project.json().status).toBe('in_progress');
      const payload = {
        workspace, mode: 'conversation', recordTab: { groupCode: 'construction', subType: 'progress' },
        provider: 'deepseek', model: 'test-model', apiKey: 'test'.repeat(4),
        messages: [
          { role: 'user', content: '帮我填下每日记录' },
          { role: 'assistant', content: '请补充施工进展。' },
          { role: 'user', content: '测试区完成绑扎' },
        ],
      };
      const post = async (phone: string) => app.inject({
        url: '/xiaomeng/chat', method: 'POST', payload,
        headers: { authorization: `Bearer ${await loginToken(app, phone)}` },
      });
      const args = { content: { constructionPart: '测试区', workName: '绑扎' } };
      const call = { function: { name: 'record_create', arguments: JSON.stringify(args) } };
      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        Response.json({ choices: [{ message: { tool_calls: [call] } }] }));
      try {
        const response = await post(users.chief.phone);
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ plan: { id: 'record_create', args } });
        const request = JSON.parse(String(provider.mock.calls[0]?.[1]?.body));
        expect(request.messages.slice(1)).toEqual(payload.messages);
        expect(request.messages[0].content).toContain('groupCode=construction、subType=progress');
        expect(request.messages[0].content).not.toContain(workspace.id);
        expect(request.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'record_create' }) }));
        expect((await post(users.extContractor.phone)).statusCode).toBe(502);
        const restricted = JSON.parse(String(provider.mock.calls[1]?.[1]?.body));
        expect(restricted.tools).not.toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: 'record_create' }) }));

        const home = { function: { name: 'project_home', arguments: '{}' } };
        const proposals = (...calls: typeof home[]) => Response.json({ choices: [{ message: { tool_calls: calls } }] });
        payload.messages = [{ role: 'user', content: '先看首页，再新增每日记录' }];
        provider.mockResolvedValueOnce(proposals(home, call));
        expect((await post(users.chief.phone)).json()).toEqual({
          plan: { id: 'project_home', args: {} }, nextPlans: [{ id: 'record_create', args }],
        });
        provider.mockResolvedValueOnce(proposals(home, call));
        const rejected = await post(users.extContractor.phone);
        expect(rejected.statusCode).toBe(502);
        expect(rejected.json()).not.toHaveProperty('plan');
        provider.mockResolvedValueOnce(proposals(home));
        const incomplete = await post(users.chief.phone);
        expect(incomplete.statusCode).toBe(502);
        expect(incomplete.json()).not.toHaveProperty('plan');
        provider.mockResolvedValueOnce(proposals(...Array.from({ length: 7 }, () => home)));
        expect((await post(users.chief.phone)).statusCode).toBe(502);
        const workflow = { function: { name: 'prepare_workflow', arguments: JSON.stringify({
          steps: [{ name: 'project_home', args: {} }, { name: 'record_create', args }],
        }) } };
        provider.mockResolvedValueOnce(proposals(workflow));
        expect((await post(users.chief.phone)).json()).toEqual({
          plan: { id: 'project_home', args: {} }, nextPlans: [{ id: 'record_create', args }],
        });
        provider.mockResolvedValueOnce(proposals(workflow));
        const denied = await post(users.extContractor.phone);
        expect(denied.statusCode).toBe(502);
        expect(denied.json()).not.toHaveProperty('plan');
        provider.mockResolvedValueOnce(new Response('测试-上游原始响应不可转发', { status: 402 }));
        const insufficient = await post(users.chief.phone);
        expect(insufficient.statusCode).toBe(502);
        expect(insufficient.json().message).toBe('DeepSeek 账户余额不足，请充值或更换可用密钥。未执行本次指令。');
        expect(insufficient.json()).not.toHaveProperty('plan');
      } finally {
        provider.mockRestore();
      }
    });
  });
});
