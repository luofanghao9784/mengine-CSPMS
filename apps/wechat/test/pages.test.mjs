import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

const root = path.resolve(import.meta.dirname, '../miniprogram');
const homeData = { summary: { name: '测试-首页' }, records: {}, photos: [], weather: { weather: '雷阵雨' } };

// 每条用例使用独立的小程序模块缓存。只替换微信宿主及接口，不读取个人配置和草稿。
function mini() {
  const storage = new Map();
  const pages = [];
  const wx = {
    getAppBaseInfo: () => ({ theme: 'light' }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, JSON.parse(JSON.stringify(value))),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    removeStorageSync: key => storage.delete(key),
    request: vi.fn(), uploadFile: vi.fn(), reLaunch: vi.fn(), pageScrollTo: vi.fn(),
    setNavigationBarTitle: vi.fn(), disableAlertBeforeUnload: vi.fn(), enableAlertBeforeUnload: vi.fn(),
  };
  const cache = new Map([[path.join(root, 'lib/config.js'), { apiBase: 'https://example.invalid' }]]);
  function load(name, base = root) {
    const file = path.resolve(base, name + '.js');
    if (cache.has(file)) return cache.get(file);
    const module = { exports: {} };
    cache.set(file, module.exports);
    runInNewContext(readFileSync(file, 'utf8'), {
      // 微信的页面和工具模块共用日期构造器，保证目录中的日期校验遵循宿主时钟。
      module, exports: module.exports, wx, Date, setTimeout, clearTimeout, setInterval, clearInterval, getCurrentPages: () => pages,
      require: child => load(child, path.dirname(file)),
      Page: definition => { module.exports = definition; },
      Component: definition => { module.exports = definition; },
    }, { filename: file });
    cache.set(file, module.exports);
    return module.exports;
  }
  const session = load('lib/session');
  const { state } = session;
  state.me = { user: { id: '测试-甲' }, tenants: [] };
  state.project = { tenantId: '测试-租户', projectId: 'test-a', status: 'in_progress' };
  state.session = { wechat: true, expiresAt: '2099-01-01T00:00:00Z' };
  state.access = { role: 'chief', permissions: ['project.home.view', 'project.record.view'] };
  session.toast.ifHidden = vi.fn();
  session.backWithMessage = vi.fn();
  function page(name) {
    const route = 'pages/' + name + '/' + name;
    const definition = load(route);
    const instance = {
      ...definition, route, data: { ...definition.data },
      setData(patch, done) { Object.assign(this.data, patch); done?.(); },
      selectComponent: () => ({ confirm: ({ success }) => success({ confirm: true }) }),
    };
    pages.push(instance);
    return instance;
  }
  return { page, state, wx, session, load };
}

afterEach(() => vi.useRealTimers());

describe('微信项目团队', () => {
  const event = dataset => ({ currentTarget: { dataset } });
  const summary = { memberCount: 3, requiredCount: 3, vacantCount: 1, reviewCount: 1 };
  function scenario() {
    const env = mini();
    const { wx, state } = env;
    const { projectId, tenantId } = state.project;
    Object.assign(state.project, { via: 'member', position: 'chief_supervisor', role: 'chief', name: '测试-工程' });
    Object.assign(state.access, { via: 'member', tenantId, projectId });
    state.me.tenants = [{ tenantId, kind: 'staff', role: 'company_user' }];
    state.me.projects = [state.project];
    wx.navigateTo = vi.fn();
    wx.stopPullDownRefresh = vi.fn();
    const data = {
      project: { id: projectId, name: state.project.name }, summary, meId: 'chief', canManage: false, snapshot: false,
      members: [
        { id: 'chief', name: '测试-甲', position: 'chief_supervisor' },
        { id: 'inspector', name: '测试-同名', position: 'inspector' },
        { id: 'prof', name: '测试-同名', position: 'prof_supervisor' },
      ],
      areas: [
        { name: '测试-甲区', scopes: [
          { id: 'civil', specialty: '土建', leadId: 'chief', assistantIds: ['prof'], needsReview: false },
          { id: 'electric', specialty: '机电', leadId: null, assistantIds: ['chief'], needsReview: false },
        ] },
        { name: '测试-乙区', scopes: [
          { id: 'water', specialty: '给排水', leadId: 'inspector', assistantIds: [], needsReview: true },
        ] },
      ],
    };
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data }));
    return { ...env, data };
  }

  async function manager() {
    const env = scenario();
    const { data, page } = env;
    env.session.toast.success = vi.fn();
    data.areas[0].id = 'a';
    data.areas[1].id = 'b';
    Object.assign(data, {
      version: 'version-1', canManage: true, candidates: [{ id: 'staff', name: '测试-公司监理' }],
      catalog: [{ id: 's1', name: '土建' }, { id: 's2', name: '机电' }, { id: 's3', name: '给排水' }],
    });
    const team = page('team');
    team.onLoad();
    await team.onShow();
    return { ...env, team };
  }

  it('只保留三个栏目，分工按本人、空缺、复核互斥筛选，保留搜索并重算分组', async () => {
    const { team, data } = await manager();
    const template = readFileSync(path.join(root, 'pages/team/team.wxml'), 'utf8');
    expect([...template.matchAll(/role="tab"[^>]*data-tab="([^"]+)"[^>]*>([^<]+)</gu)].map(match => match.slice(1))).toEqual([
      ['all', '责任分工'], ['members', '监理成员'], ['catalog', '区域与专业'],
    ]);
    expect(template).toContain('wx:if="{{me}}"');
    expect(template).toContain('wx:if="{{summary.reviewCount}}"');
    team.selectFilter(event({ filter: 'mine' }));
    team.expand(event({ id: 'civil' }));
    team.selectFilter(event({ filter: 'review' }));
    expect(team.data.expanded).toBe('');
    expect(team.data.rows.map(row => row.id)).toEqual(['water']);
    team.search({ detail: { value: '机电' } });
    expect(team.data.rows).toEqual([]);
    team.selectFilter(event({ filter: 'vacant' }));
    expect(team.data.search).toBe('机电');
    expect(team.data.rows.map(row => [row.id, row.start])).toEqual([['electric', true]]);
    team.reset();
    expect(team.data.filter).toBe('vacant');
    team.selectFilter(event({ filter: 'review' }));
    data.areas[1].scopes[0].needsReview = false;
    data.summary = { ...data.summary, reviewCount: 0 };
    await team.onPullDownRefresh();
    expect(team.data.filter).toBe('all');
    team.selectFilter(event({ filter: 'mine' }));
    data.meId = null;
    await team.retry();
    expect(team.data.filter).toBe('all');
    expect(team.data.canManage).toBe(false);
  });

  it('区域与专业共用搜索，分别分页，未关联项仍能编辑，切换栏目清空结果', async () => {
    const { team, data } = await manager();
    data.areas.push(...Array.from({ length: 4 }, (_, i) => ({ id: 'new' + i, name: '测试-新区' + i, scopes: [] })));
    data.catalog.push(...Array.from({ length: 3 }, (_, i) => ({ id: 'extra' + i, name: '测试-新专业' + i })));
    await team.retry();
    team.selectTab(event({ tab: 'catalog' }));
    expect(team.data.sections.map(s => [s.kind, s.items.length, s.total, s.more])).toEqual([
      ['areas', 4, 6, true], ['specialties', 4, 6, true],
    ]);
    team.moreCatalog(event({ kind: 'areas' }));
    expect(team.data.sections.map(s => s.items.length)).toEqual([6, 4]);
    team.moreCatalog(event({ kind: 'specialties' }));
    expect(team.data.sections[1].items[5]).toEqual({ id: 'extra2', title: '测试-新专业2', links: [] });
    team.search({ detail: { value: '甲区' } });
    expect(team.data.sections.map(s => s.items.map(row => row.id))).toEqual([['a'], ['s1', 's2']]);
    team.search({ detail: { value: '新专业2' } });
    expect(team.data.sections.map(s => s.items.map(row => row.id))).toEqual([[], ['extra2']]);
    team.openEdit(event({ kind: 'members', id: 'prof' }));
    expect(team.data.editor).toBeNull();
    team.openEdit(event({ kind: 'specialties', id: 'extra2' }));
    expect(team.data.editor).toMatchObject({ type: 'specialties', name: '测试-新专业2', selected: [] });
    team.cancelEdit();
    team.selectTab(event({ tab: 'members' }));
    expect(team.data.sections).toEqual([]);
    expect(team.data.search).toBe('');
    expect(team.data.rows.map(row => row.id)).toEqual(['chief', 'inspector', 'prof']);
  });

  it.each(['普通成员', '结束快照'])('%s可以查两个清单，不能通过任一清单修改团队', async mode => {
    const { team, data, wx } = await manager();
    if (mode === '普通成员') data.meId = 'prof';
    else data.snapshot = true;
    await team.retry();
    team.selectTab(event({ tab: 'catalog' }));
    expect(team.data.canManage).toBe(false);
    expect(team.data.sections.map(s => s.total)).toEqual([2, 3]);
    for (const kind of ['areas', 'specialties']) {
      team.openEdit(event({ kind }));
      expect(team.data.editor).toBeNull();
      await team.saveEdit(event({}));
    }
    expect(wx.request.mock.calls.map(([req]) => req.method)).toEqual(['GET', 'GET']);
    team.onHide();
    expect(team.data.sections).toEqual([]);
  });

  it('团队名称和人员搜索输入框留足文本高度，选择器单独适配长名称', () => {
    const form = readFileSync(path.join(root, 'pages/team/manage.wxml'), 'utf8');
    const style = readFileSync(path.join(root, 'pages/team/team.wxss'), 'utf8');
    expect(form.match(/<input class="team-input team-text-input"/gu)).toHaveLength(2);
    expect(style).toMatch(/\.team-text-input\s*\{[^}]*height: var\(--ly-touch\);[^}]*padding: 0 12px;/u);
    expect(form).toContain('class="team-input field-row"');
  });

  it('总监检索专业，保留原有区域改名，成功后从回执更新并清除首页缓存', async () => {
    const { team, wx, data, state, session } = await manager();
    state.views.set('dashboard', {});
    team.selectTab(event({ tab: 'catalog' }));
    team.search({ detail: { value: '土建' } });
    expect(team.data.sections[1].items).toEqual([{ id: 's1', title: '土建', links: ['测试-甲区'] }]);
    team.openEdit(event({ kind: 'specialties', id: 's1' }));
    expect(team.data.editor.selected).toEqual(['a']);
    team.editName({ detail: { value: '测试-结构' } });
    const updated = structuredClone(data);
    updated.version = 'version-2';
    updated.catalog[0].name = '测试-结构';
    updated.areas[0].scopes[0].specialty = '测试-结构';
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: updated }));
    await team.saveEdit(event({}));
    expect(wx.request.mock.calls[1][0]).toMatchObject({
      url: 'https://example.invalid/projects/test-a/team', method: 'POST',
      data: { version: 'version-1', action: 'specialty', specialtyId: 's1', name: '测试-结构', areaIds: ['a'] },
    });
    expect(session.toast.success).toHaveBeenCalledExactlyOnceWith('专业已保存');
    expect(team.data.sections[1].items[0]).toEqual({ id: 's1', title: '测试-结构', links: ['测试-甲区'] });
    expect(team.data.editor).toBeNull();
    expect(state.views.has('dashboard')).toBe(false);
    team.selectTab(event({ tab: 'catalog' }));
    team.openEdit(event({ kind: 'areas' }));
    team.editName({ detail: { value: '测试-空区' } });
    await team.saveEdit(event({}));
    expect(wx.request.mock.calls[2][0].data).toEqual({
      action: 'area', name: '测试-空区', areaId: null, specialties: [], version: 'version-2',
    });
  });

  it.each([
    ['areas', 'a', { action: 'retire', areaId: 'a' }, '协作 测试-同名（2）'],
    ['specialties', 's1', { action: 'removeSpecialty', specialtyId: 's1' }, '主责 测试-甲'],
    ['members', 'prof', { action: 'removeMember', memberId: 'prof' }, '协作　测试-甲区（土建）'],
  ])('删除 %s 列出影响，取消不写，确认后仅提交一次', async (tab, id, expected, line) => {
    const { team, wx } = await manager();
    team.selectTab(event({ tab: tab === 'members' ? 'members' : 'catalog' }));
    team.openEdit(event({ kind: tab, id }));
    const confirm = vi.fn(({ success }) => success({ confirm: false }));
    team.selectComponent = () => ({ confirm });
    await team.saveEdit(event({ remove: true }));
    expect(confirm.mock.calls[0][0]).toMatchObject({ sheet: true, danger: true });
    expect(confirm.mock.calls[0][0].content).toContain(line);
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(team.data.editor.id).toBe(id);
    confirm.mockImplementationOnce(({ success }) => success({ confirm: true }));
    await Promise.all([team.saveEdit(event({ remove: true })), team.saveEdit(event({ remove: true }))]);
    expect(wx.request).toHaveBeenCalledTimes(2);
    expect(wx.request.mock.calls[1][0].data).toEqual({ ...expected, version: 'version-1' });
  });

  it('按人员标记增减，协作转主责后改回可恢复，并逐人列出删除影响', async () => {
    const { team, data, wx } = await manager();
    data.areas[0].scopes[0].assistantIds = ['prof', 'inspector'];
    await team.onShow();
    team.selectTab(event({ tab: 'all' }));
    team.openEdit(event({ id: 'civil' }));
    team.toggleChoice(event({ id: 'prof' }));
    team.toggleChoice(event({ id: 'inspector' }));
    expect(team.data.editor.choices.map(row => [row.id, row.change])).toEqual([
      ['chief', ''], ['inspector', '取消协作'], ['prof', '取消协作'],
    ]);
    team.toggleChoice(event({ id: 'prof' }));
    expect(team.data.editor.choices[2].change).toBe('');
    team.chooseOption({ detail: { value: '3' } });
    expect(team.data.editor.promoted).toBe(true);
    expect(team.data.editor.previousLead).toBe('测试-甲');
    team.chooseOption({ detail: { value: '1' } });
    expect(team.data.editor.promoted).toBe(false);
    expect(team.data.editor.previousLead).toBe('');
    expect(team.data.editor.selectedCount).toBe(1);
    team.cancelEdit();
    team.selectTab(event({ tab: 'catalog' }));
    team.openEdit(event({ kind: 'specialties', id: 's1' }));
    const confirm = vi.fn(({ success }) => success({ confirm: false }));
    team.selectComponent = () => ({ confirm });
    await team.saveEdit(event({ remove: true }));
    expect(confirm.mock.calls[0][0].content.split('\n')).toEqual([
      '将结束以下分工', '测试-甲区（土建）', '主责 测试-甲', '协作 测试-同名（2）', '协作 测试-同名（1）',
    ]);
    expect(wx.request).toHaveBeenCalledTimes(2);
  });

  it('分工只汇总多人协作，展开可查完整人员，改选主责时协作计数同步变化', async () => {
    const { team } = await manager();
    team.selectTab(event({ tab: 'all' }));
    expect(team.data.rows[0].title).toBe('测试-甲区（土建）');
    team.openEdit(event({ id: 'civil' }));
    expect(team.data.editor.title).toBe('测试-甲区（土建）');
    expect(team.data.editor.options).toEqual([
      '暂不指定', '测试-甲 总监理工程师', '测试-同名（1） 监理员', '测试-同名（2） 专业监理工程师',
    ]);
    expect(team.data.editor.selectedCount).toBe(1);
    team.chooseOption({ detail: { value: '3' } });
    expect(team.data.editor.selectedCount).toBe(0);
    team.chooseOption({ detail: { value: '1' } });
    expect(team.data.editor.selectedCount).toBe(1);
    team.toggleChoice(event({ id: 'inspector' }));
    expect(team.data.editor.selectedCount).toBe(2);
    expect(team.data.editor.choices[1].change).toBe('新增协作');
    team.toggleChoice(event({ id: 'inspector' }));
    expect(team.data.editor.choices[1].change).toBe('');
    expect(team.data.editor.selectedCount).toBe(1);
    team.cancelEdit();
    team.selectTab(event({ tab: 'catalog' }));
    team.openEdit(event({ kind: 'areas', id: 'a' }));
    expect(team.data.editor.selectedCount).toBe(2);
    const template = readFileSync(path.join(root, 'pages/team/manage.wxml'), 'utf8');
    expect(template).toContain('{{editor.selectedCount}}');
    expect(template).toContain('{{item.change}}');
    expect(template).toContain('wx:if="{{editor.promoted}}"');
  });

  it('总监不能调整本人，搜索公司员工加人、改岗和更换主责，主责不能兼协作', async () => {
    const { team, wx } = await manager();
    team.selectTab(event({ tab: 'members' }));
    team.openEdit(event({ id: 'chief' }));
    expect(team.data.editor).toBeNull();
    team.openEdit(event({}));
    await team.saveEdit(event({}));
    expect(team.data.issue).toBe('请选择岗位');
    team.findCandidate({ detail: { value: '公司监理' } });
    expect(team.data.editor.candidates).toEqual([{ id: 'staff', name: '测试-公司监理' }]);
    team.chooseCandidate(event({ id: 'staff' }));
    team.chooseOption({ detail: { value: '3' } });
    await team.saveEdit(event({}));
    expect(wx.request.mock.calls[1][0].data).toEqual({
      version: 'version-1', action: 'addMember', tenantMemberId: 'staff', position: 'inspector',
    });
    team.openEdit(event({ id: 'prof' }));
    team.chooseOption({ detail: { value: '2' } });
    await team.saveEdit(event({}));
    expect(wx.request.mock.calls[2][0].data).toEqual({
      version: 'version-1', action: 'position', memberId: 'prof', position: 'safety_supervisor',
    });
    team.selectTab(event({ tab: 'all' }));
    team.openEdit(event({ id: 'civil' }));
    team.chooseOption({ detail: { value: '3' } });
    team.toggleChoice(event({ id: 'inspector' }));
    await team.saveEdit(event({}));
    expect(wx.request.mock.calls[3][0].data).toEqual({
      version: 'version-1', action: 'assign', scopeId: 'civil', leadId: 'prof', assistantIds: ['inspector'],
    });
  });

  it.each([403, 409, 200])('已失权、版本过期或回执不完整时不能沿用旧表单 %s', async statusCode => {
    const { team, wx, session } = await manager();
    team.selectTab(event({ tab: 'catalog' }));
    team.openEdit(event({ kind: 'areas', id: 'a' }));
    team.editName({ detail: { value: '测试-新名称' } });
    wx.request.mockImplementationOnce(req => req.success({ statusCode, data: {} }));
    await team.saveEdit(event({}));
    expect(team.data.canManage).toBe(false);
    expect(session.toast.success).not.toHaveBeenCalled();
    expect(team.team).toBeNull();
    expect(team.data.editor).toBeNull();
    expect(team.data.rows).toEqual([]);
    if (statusCode === 403) expect(wx.reLaunch).toHaveBeenCalledTimes(1);
    else expect(team.data.error).toBe(statusCode === 409 ? '团队已变化，请刷新后再操作' : '未确认保存结果，请刷新核对');
    await team.saveEdit(event({}));
    expect(wx.request).toHaveBeenCalledTimes(2);
  });

  it('只读会话无维护按钮，直接调用页面方法也不写入', async () => {
    const { page, wx } = scenario();
    const team = page('team');
    team.onLoad();
    await team.onShow();
    team.selectTab(event({ tab: 'members' }));
    team.openEdit(event({ id: 'prof' }));
    expect(team.data.editor).toBeNull();
    await team.saveEdit(event({ remove: true }));
    expect(wx.request).toHaveBeenCalledTimes(1);
    const template = readFileSync(path.join(root, 'pages/team/team.wxml'), 'utf8');
    expect(template).toContain('wx:if="{{canManage && editor}}"');
    expect(template).toContain('wx:if="{{canManage && !item.chief}}"');
  });

  it('首页接入真实概况摘要，进入当前项目团队，首页之外不提供切换入口', async () => {
    vi.useFakeTimers();
    const { page, wx, load, state, session } = scenario();
    session.projectRequest = vi.fn(path => Promise.resolve(path === '/home' ? {
      constructionProgress: { constructedDays: 1, totalDays: 10 }, profile: {}, investment: {}, weather: { today: null },
      photos: [], teamSummary: summary,
    } : { today: '2026-11-12', days: [] }));
    load('lib/records').overview = vi.fn().mockResolvedValue({ items: [], byStatus: {} });
    const dashboard = page('dashboard');
    dashboard.onLoad();
    await dashboard.onShow();
    expect(dashboard.data.canViewTeam).toBe(true);
    expect(dashboard.data.summary.team).toEqual(summary);
    dashboard.go(event({ page: 'team' }));
    expect(wx.navigateTo).toHaveBeenCalledExactlyOnceWith({ url: '/pages/team/team', fail: expect.any(Function) });
    const app = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8'));
    expect(app.pages.filter((route) => route === 'pages/team/team')).toEqual(['pages/team/team']);
    state.me.tenants[0].kind = 'external';
    dashboard.go(event({ page: 'team' }));
    expect(wx.navigateTo).toHaveBeenCalledTimes(1);
    dashboard.onHide();
    const template = readFileSync(path.join(root, 'pages/team/team.wxml'), 'utf8');
    expect(template).not.toContain('project-switch');
    expect(template).not.toContain('data-page="account"');
    expect(template).not.toContain('保存分工');
    expect(template).toContain('主责 {{me.lead}} 项　协作 {{me.assist}} 项');
    expect(template).toContain('监理成员 {{total}} 人');
    const home = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
    expect(home).toContain('wx:if="{{canViewTeam && summary && summary.team}}"');
    expect(home).toContain('在册监理 {{summary.team.memberCount}} 人　{{summary.team.requiredCount');
  });

  it('默认看全部分工，筛选本人主责与协作，按区域、专业、姓名和岗位搜索，查成员详情，全程只发一次 GET', async () => {
    const { page, wx, state } = scenario();
    const team = page('team');
    team.onLoad();
    await team.onShow();
    expect(team.data.tab).toBe('all');
    expect(team.data.filter).toBe('all');
    expect(team.data.rows.map(row => [row.id, row.area, row.specialty, row.start])).toEqual([
      ['civil', '测试-甲区', '土建', true], ['electric', '测试-甲区', '机电', false], ['water', '测试-乙区', '给排水', true],
    ]);
    team.selectFilter(event({ filter: 'mine' }));
    expect(team.data.filter).toBe('mine');
    expect(team.data.me).toEqual({ chief: true, lead: 1, assist: 1 });
    expect(team.data.rows.map(row => [row.id, row.mine, row.lead, row.helpers])).toEqual([
      ['civil', '主责', '测试-甲', '测试-同名（2）'], ['electric', '协作', '待分配', '测试-甲'],
    ]);
    team.selectTab(event({ tab: 'all' }));
    expect(team.data.total).toBe(3);
    team.selectFilter(event({ filter: 'vacant' }));
    expect(team.data.rows.map(row => row.id)).toEqual(['electric']);
    team.selectFilter(event({ filter: 'all' }));
    team.search({ detail: { value: '乙区' } });
    expect(team.data.rows.map(row => [row.id, row.review])).toEqual([['water', true]]);
    team.search({ detail: { value: '协作　测试-同名（2）' } });
    expect(team.data.rows.map(row => row.id)).toEqual(['civil']);
    team.search({ detail: { value: '测试-同名（2）' } });
    expect(team.data.rows.map(row => row.details)).toEqual([[
      { id: 'chief', role: '主责', title: '测试-甲', position: '总监理工程师' },
      { id: 'prof', role: '协作', title: '测试-同名（2）', position: '专业监理工程师' },
    ]]);
    team.selectTab(event({ tab: 'members' }));
    team.search({ detail: { value: '给排水' } });
    expect(team.data.rows.map(row => row.title)).toEqual(['测试-同名（1）']);
    team.search({ detail: { value: '专业监理工程师' } });
    team.expand(event({ id: 'prof' }));
    expect(team.data.expanded).toBe('prof');
    expect(team.data.rows[0].assists).toEqual(['测试-甲区（土建）']);
    expect(wx.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'GET', url: 'https://example.invalid/projects/test-a/team', data: {},
    }));
    expect(state.views.has('team')).toBe(false);
    team.onHide();
    expect(team.data.rows).toEqual([]);
    expect(team.team).toBeNull();
    team.onUnload();
  });

  it('我的分工只列协作同事，展开可查完整岗位，空缺和待分工人员没有空详情', async () => {
    const { page, data } = scenario();
    data.areas[0].scopes[1].assistantIds = ['chief', 'prof'];
    data.areas[1].scopes[0].leadId = null;
    data.areas[1].scopes[0].needsReview = false;
    data.summary = { ...data.summary, vacantCount: 2, reviewCount: 0 };
    const team = page('team');
    team.onLoad();
    await team.onShow();
    team.selectFilter(event({ filter: 'mine' }));
    expect(team.data.rows.map(row => [row.mine, row.lead, row.peers])).toEqual([
      ['主责', '测试-甲', '测试-同名（2）'], ['协作', '待分配', '测试-同名（2）'],
    ]);
    team.expand(event({ id: 'electric' }));
    expect(team.data.expanded).toBe('electric');
    expect(team.data.rows[1].details).toEqual([
      { id: 'chief', role: '协作', title: '测试-甲', position: '总监理工程师' },
      { id: 'prof', role: '协作', title: '测试-同名（2）', position: '专业监理工程师' },
    ]);
    team.selectTab(event({ tab: 'all' }));
    expect(team.data.rows[1].helpers).toBe('测试-甲、测试-同名（2）');
    expect(team.data.rows[1].helperSummary).toBe('2 人');
    expect(team.data.rows[0].helperSummary).toBe('测试-同名（2）');
    team.search({ detail: { value: '同名（2）' } });
    expect(team.data.rows.map(row => row.id)).toEqual(['civil', 'electric']);
    team.reset();
    expect(team.data.rows[2].vacant).toBe(true);
    team.expand(event({ id: 'water' }));
    expect(team.data.expanded).toBe('');
    team.selectTab(event({ tab: 'members' }));
    team.expand(event({ id: 'inspector' }));
    expect(team.data.expanded).toBe('');
    const template = readFileSync(path.join(root, 'pages/team/team.wxml'), 'utf8');
    expect(template).not.toContain('下拉可刷新团队分工');
    expect(template).not.toContain('暂无具体范围');
    expect(template).toContain('wx:if="{{item.expandable}}" class="ly-chev');
    expect(template).toContain('item.peers');
  });

  it('未派驻管理员默认看全项目，返回后重取，结束快照不显示个人分工', async () => {
    const { page, state, data, wx } = scenario();
    state.me.tenants[0].role = 'company_admin';
    state.access.via = 'company_admin';
    data.meId = null;
    data.snapshot = true;
    const team = page('team');
    team.onLoad();
    await team.onShow();
    team.selectFilter(event({ filter: 'mine' }));
    expect(team.data.filter).toBe('all');
    expect(team.data.tab).toBe('all');
    expect(team.data.me).toBeNull();
    expect(team.data.snapshot).toBe(true);
    team.onHide();
    data.areas = [];
    data.summary = { ...summary, requiredCount: 0, reviewCount: 0, vacantCount: 0 };
    await team.onShow();
    expect(team.data.total).toBe(0);
    expect(team.data.summary.requiredCount).toBe(0);
    expect(wx.request).toHaveBeenCalledTimes(2);
  });

  it.each(['外部联系人', '不同项目', '其他公司', '无首页权限'])('拒绝%s直接进入，未发送名单请求', async type => {
    const { state, page, wx } = scenario();
    if (type === '外部联系人') state.me.tenants[0].kind = 'external';
    if (type === '不同项目') state.access.projectId = 'test-other';
    if (type === '其他公司') state.access.tenantId = 'test-other';
    if (type === '无首页权限') state.access.permissions = ['project.record.view'];
    const team = page('team');
    team.onLoad();
    await team.onShow();
    expect(wx.request).not.toHaveBeenCalled();
    expect(team.data.rows).toEqual([]);
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' });
  });

  it('下拉刷新时保留筛选，更新网页补位和释放后的责任范围', async () => {
    const { page, data, wx } = scenario();
    const team = page('team');
    team.onLoad();
    await team.onShow();
    team.selectTab(event({ tab: 'all' }));
    team.search({ detail: { value: '机电' } });
    team.selectFilter(event({ filter: 'vacant' }));
    expect(team.data.rows.map(item => item.id)).toEqual(['electric']);
    const template = readFileSync(path.join(root, 'pages/team/team.wxml'), 'utf8');
    expect(template).not.toContain('刷新团队');
    expect(template).not.toContain('bindtap="retry"');
    expect(template).toContain('action:\'retry\'');
    expect(JSON.parse(readFileSync(path.join(root, 'pages/team/team.json'), 'utf8')).enablePullDownRefresh).toBe(true);
    data.areas[0].scopes[1].leadId = 'prof';
    data.summary = { ...summary, vacantCount: 0 };
    await team.onPullDownRefresh();
    expect(team.data.tab).toBe('all');
    expect(team.data.search).toBe('机电');
    expect(team.data.filter).toBe('vacant');
    expect(team.data.rows).toEqual([]);
    expect(team.data.summary.vacantCount).toBe(0);
    data.areas[0].scopes[1].leadId = null;
    data.summary = summary;
    await team.onPullDownRefresh();
    expect(team.data.rows.map(item => [item.id, item.lead, item.helpers])).toEqual([['electric', '待分配', '测试-甲']]);
    expect(team.data.summary.vacantCount).toBe(1);
    expect(wx.stopPullDownRefresh).toHaveBeenCalledTimes(2);
  });

  it('刷新遇到断网或权限被收回时清掉姓名与首页缓存，禁止打开已失权内容', async () => {
    const { page, wx, state } = scenario();
    const team = page('team');
    team.onLoad();
    await team.onShow();
    wx.request.mockImplementationOnce(req => req.fail({ errMsg: 'timeout' }));
    await team.onPullDownRefresh();
    expect(wx.stopPullDownRefresh).toHaveBeenCalledTimes(1);
    expect(team.data.rows).toEqual([]);
    expect(team.data.error).toBe('连接超时，请检查网络后重试');
    await team.retry();
    expect(team.data.rows.map(row => row.id)).toEqual(['civil', 'electric', 'water']);
    state.views.set('dashboard', { data: { summary: { team: summary } } });
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 403, data: {} }));
    await team.onPullDownRefresh();
    expect(team.data.rows).toEqual([]);
    expect(team.data.chief).toBe('');
    expect(team.data.me).toBeNull();
    expect(state.views.has('dashboard')).toBe(false);
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' });
  });

  it('延迟返回的旧请求不能覆盖新分工，切换项目时清除旧数据', async () => {
    const { page, wx, data, state } = scenario();
    let first;
    wx.request.mockImplementationOnce(req => { first = req; });
    const team = page('team');
    team.onLoad();
    const waiting = team.onShow();
    await team.retry();
    first.success({ statusCode: 200, data: { ...data, areas: [] } });
    await waiting;
    expect(team.data.total).toBe(3);
    expect(team.data.rows.map(row => row.id)).toEqual(['civil', 'electric', 'water']);
    let last;
    wx.request.mockImplementationOnce(req => { last = req; });
    const switching = team.retry();
    state.project = { ...state.project, projectId: 'test-other' };
    last.success({ statusCode: 200, data });
    await switching;
    expect(team.data.rows).toEqual([]);
    expect(team.data.chief).toBe('');
    expect(team.data.summary).toBeNull();
    expect(team.team).toBeNull();
  });
});

describe('微信页面', () => {
  it('所有注册页面都可加载且具备模板和配置', () => {
    const { page } = mini();
    const { pages } = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8'));
    expect(pages.length).toBeGreaterThanOrEqual(19);
    for (const route of pages) {
      expect(page(route.split('/')[1]).route).toBe(route);
      expect(readFileSync(path.join(root, route + '.wxml'), 'utf8').trim().length).toBeGreaterThan(0);
      expect(JSON.parse(readFileSync(path.join(root, route + '.json'), 'utf8'))).toBeTypeOf('object');
    }
  });

  it('仅顶部纵向下拉刷新，刷新期间不重复触发，离开页面停止定时更新', async () => {
    vi.useFakeTimers();
    const { page, load } = mini();
    const fetch = vi.fn().mockResolvedValue(homeData);
    load('lib/project-home').loadProjectHome = fetch;
    const dashboard = page('dashboard');
    await dashboard.onShow();
    expect(dashboard.data.weather.cover).toBe('/assets/dashboard/weather/thunder.jpg');
    expect(dashboard.data.shortcuts.map(item => item.page)).toEqual(['calendar', 'records']);
    const pull = (x, y) => {
      dashboard.startPull({ touches: [{ clientX: 0, clientY: 0 }] });
      return dashboard.finishPull({ changedTouches: [{ clientX: x, clientY: y }] });
    };
    await pull(100, 70);
    dashboard.trackHomeScroll({ detail: { scrollTop: 2 } });
    await pull(0, 90);
    expect(fetch).toHaveBeenCalledTimes(1);
    dashboard.trackHomeScroll({ detail: { scrollTop: 0 } });
    const first = pull(0, 64);
    expect(dashboard.data.refreshing).toBe(true);
    await Promise.all([first, pull(0, 90)]);
    expect(dashboard.data.refreshing).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(300000);
    expect(fetch).toHaveBeenCalledTimes(3);
    dashboard.onHide();
    await vi.advanceTimersByTimeAsync(300000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('切换项目后忽略旧首页响应，权限收回时清空可见内容', async () => {
    const { page, state, load, wx } = mini();
    const fetch = vi.fn().mockResolvedValue(homeData);
    load('lib/project-home').loadProjectHome = fetch;
    const dashboard = page('dashboard');
    const original = state.project;
    const pending = dashboard.onShow();
    state.project = { ...original, projectId: 'test-b' };
    await pending;
    expect(dashboard.data.summary).toBeNull();
    state.project = original;
    await dashboard.retry();
    expect(dashboard.data.summary.name).toBe('测试-首页');
    fetch.mockRejectedValueOnce({ status: 403 });
    await dashboard.retry();
    expect(dashboard.data.summary).toBeNull();
    expect(state.views.has('dashboard')).toBe(false);
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' });
  });

  it('新建草稿按账号、租户、项目隔离，关闭项目后不可继续编辑', () => {
    const { state, load } = mini();
    state.access.permissions.push('project.record.create', 'project.record.update_own');
    const editor = load('lib/record-editor');
    const row = editor.editRow('construction', 'environment');
    editor.keepLocal(row);
    expect(editor.localCopies().map(item => item.key)).toEqual([row.key]);
    for (const [obj, key] of [[state.me.user, 'id'], [state.project, 'tenantId'], [state.project, 'projectId']]) {
      const old = obj[key];
      obj[key] = '测试-另一范围';
      expect(editor.loadLocal(row.key)).toBeNull();
      expect(editor.localCopies()).toEqual([]);
      expect(() => editor.keepLocal(row)).toThrow('当前项目已变更');
      obj[key] = old;
    }
    state.project.status = 'closed';
    expect(editor.localCopies()).toEqual([]);
  });

  it('新建超时后按同一请求号回查，未落库才允许重提，更新携带版本', async () => {
    const { state, load, wx } = mini();
    state.access.permissions.push('project.record.create', 'project.record.update_own');
    const editor = load('lib/record-editor');
    const row = editor.editRow('construction', 'environment');
    row.values.weatherOk = 'true';
    wx.request.mockImplementationOnce(req => req.fail({ errMsg: 'timeout' }))
      .mockImplementationOnce(req => req.success({ statusCode: 200, data: { id: null } }))
      .mockImplementationOnce(req => req.success({ statusCode: 201, data: { id: 'test-id' } }))
      .mockImplementationOnce(req => req.success({ statusCode: 200, data: { status: 'submitted' } }));
    await expect(editor.persist(row, 'draft', vi.fn())).rejects.toThrow('连接超时');
    expect(editor.loadLocal(row.key).pending).toBe('draft');
    expect(await editor.confirmPending(row)).toBeNull();
    expect(wx.request.mock.calls[1][0].url).toMatch(new RegExp('/records/by-request/' + row.key + '$'));
    const saved = await editor.persist(row, 'draft', vi.fn());
    expect(wx.request.mock.calls[2][0].header['Idempotency-Key']).toBe(row.key);
    Object.assign(row, { id: saved.id, version: '测试-版本', pending: '' });
    await editor.persist(row, 'submit', vi.fn());
    expect(wx.request.mock.calls[3][0].url).toMatch(/\/records\/test-id\/update$/u);
    expect(wx.request.mock.calls[3][0].data).toMatchObject({ action: 'submit', expectedUpdatedAt: row.version });
  });

  it('编辑页离线提交只存本机，恢复联网后由本人重新提交', async () => {
    const { page, state, load, wx } = mini();
    state.access.permissions.push('project.record.create');
    const editor = load('lib/record-editor');
    const form = page('edit');
    const row = editor.editRow('construction', 'environment');
    row.values.weatherOk = 'true';
    Object.assign(form, {
      project: state.project, session: state.session, row, references: {}, removed: [],
      form: load('lib/catalog').findRecordSubType(row.groupCode, row.typeCode),
    });
    form.render();
    wx.getNetworkType = vi.fn()
      .mockImplementationOnce(({ success }) => success({ networkType: 'none' }))
      .mockImplementationOnce(({ success }) => success({ networkType: 'wifi' }));
    wx.switchTab = vi.fn();
    const event = { currentTarget: { dataset: { action: 'submit' } } };
    await form.save(event);
    expect(form.data.note).toBe('当前离线，联网后请重新提交');
    expect(editor.localCopies()).toHaveLength(1);
    expect(wx.request).not.toHaveBeenCalled();
    wx.request.mockImplementation(req => req.success({
      statusCode: 201, data: { id: 'test-saved', recordDate: row.date, status: 'submitted' },
    }));
    await Promise.all([form.save(event), form.save(event)]);
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(state.savedMessage).toEqual({ id: 'test-saved', text: '已提交审批' });
    expect(editor.localCopies()).toEqual([]);
  });

  it('无权删除不发请求，有权删除连续点两次只提交一次', async () => {
    const { page, state, wx } = mini();
    const record = page('record');
    Object.assign(record, { session: state.session, project: state.project, id: 'test-record' });
    record.setData({ loading: false, deletable: true });
    await record.deleteRecord();
    expect(wx.request).not.toHaveBeenCalled();
    state.access.permissions.push('project.record.update_own');
    wx.request.mockImplementation(req => req.success({ statusCode: 204 }));
    await Promise.all([record.deleteRecord(), record.deleteRecord()]);
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(wx.request.mock.calls[0][0].data).toEqual({ ids: ['test-record'] });
  });

  const review = { targetType: 'daily_record', expectedStatus: 'submitted', expectedUpdatedAt: '测试-版本' };
  const actions = [
    {
      action: 'approve', endpoint: '/approvals/approve', reply: { approvedCount: 1 }, message: '已通过',
      body: { ...review, ids: ['test-id'] },
    },
    {
      action: 'return', endpoint: '/approvals/return', reply: { id: 'test-id', decision: 'returned' }, message: '已退回填报人',
      body: { ...review, id: 'test-id', reason: '测试-原因' },
    },
    {
      action: 'void', endpoint: '/payment-changes', reply: { id: 'test-change' }, message: '作废申请已提交',
      body: { recordId: 'test-id', updatedAt: '测试-版本', reason: '测试-原因', proposed: null },
    },
    {
      action: 'approveVoid', endpoint: '/payment-changes/decision', reply: { generated: 1 }, message: '记录已作废',
      body: { id: 'test-change', approve: true, note: '' },
    },
  ];

  async function openHandle(action) {
    const { page, state, wx, session } = mini();
    const record = page('record');
    Object.assign(record, { id: 'test-id', project: state.project, session: state.session, version: '测试-版本' });
    record.setData({ loading: false, reviewable: true, documents: [], voidable: true, voidApplication: { id: 'test-change' } });
    const handle = page('handle');
    handle.onLoad({ action });
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: '/pages/index/index' });
    await handle.submit();
    expect(wx.request).not.toHaveBeenCalled();
    state.access.permissions.push('project.approval.view', 'project.approval.decide', 'project.record.update_own');
    state.views.set('record:test-id', {});
    state.views.set('approval', {});
    handle.onLoad({ action });
    return { handle, state, wx, session };
  }

  it.each(actions)('$action 需要授权、回执并禁止重复提交', async ({ action, endpoint, reply, body, message }) => {
    const { handle, state, wx, session } = await openHandle(action);
    if (handle.data.needReason) {
      await handle.submit();
      expect(handle.data.errorField).toBe('reason');
      handle.input({ detail: { value: '测试-原因' } });
    }
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: reply }));
    await Promise.all([handle.submit(), handle.submit()]);
    await handle.submit();
    expect(handle.data.checked).toBe(true);
    expect(handle.data.error).toBe('');
    expect(session.backWithMessage).toHaveBeenCalledExactlyOnceWith(handle, message);
    expect(state.views.has('record:test-id')).toBe(false);
    expect(state.views.has('approval')).toBe(false);
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(wx.request.mock.calls[0][0].url).toBe('https://example.invalid/projects/test-a' + endpoint);
    expect(wx.request.mock.calls[0][0].method).toBe('POST');
    expect(wx.request.mock.calls[0][0].data).toEqual(body);
  });

  it.each(actions)('$action 缺少回执不能提示成功或清除缓存', async ({ action }) => {
    const { handle, state, wx, session } = await openHandle(action);
    if (handle.data.needReason) handle.input({ detail: { value: '测试-原因' } });
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {} }));
    await handle.submit();
    await handle.submit();
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(handle.data.error).toBe('未收到完整回执，请返回详情核对结果');
    expect(session.backWithMessage).not.toHaveBeenCalled();
    expect(state.views.has('record:test-id')).toBe(true);
    expect(state.views.has('approval')).toBe(true);
  });

  async function openPhoto(canArchive) {
    const { page, state, wx, session } = mini();
    state.access.permissions.push('project.record.create');
    if (canArchive) state.access.permissions.push('project.archive.upload');
    const photo = page('photo');
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      batchId: 'test-batch', project: '测试-项目', author: '测试-作者', weather: '晴',
    } }));
    await photo.onLoad();
    expect(wx.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      url: 'https://example.invalid/projects/test-a/site-photos/context', method: 'GET',
    }));
    expect(photo.data.canArchive).toBe(canArchive);
    return { photo, wx, session };
  }

  it('有拍照权但无归档权时只能填写记录，直接提交不能上传或归档', async () => {
    const { photo, wx } = await openPhoto(false);
    photo.append([{ src: 'test-album.jpg', source: 'album' }]);
    photo.review();
    expect(photo.data.primary).toBe('填写记录');
    expect(photo.data.needsPurpose).toBe(true);
    await photo.submit();
    expect(wx.uploadFile).not.toHaveBeenCalled();
    expect(wx.request).toHaveBeenCalledTimes(1);
  });

  it('拍照冻结位置，有权归档时上传中断后保留已保存的照片', async () => {
    const { photo, wx, session } = await openPhoto(true);
    photo.visible = true;
    photo.setData({ live: true, ready: true, location: '测试-位置' });
    wx.createCameraContext = () => ({ takePhoto: ({ success, complete }) => {
      photo.setData({ location: '测试-新位置' });
      success({ tempImagePath: 'test-camera.jpg' });
      complete();
    } });
    photo.take();
    expect(photo.data.photos[0].location).toBe('测试-位置');
    photo.append([{ src: 'test-album.jpg', source: 'album' }]);
    photo.review();
    expect(photo.data.primary).toBe('确认上传');
    expect(photo.data.needsPurpose).toBe(false);
    wx.uploadFile.mockImplementationOnce(req => req.success({ statusCode: 201, data: { id: 'test-1' } }))
      .mockImplementationOnce(req => req.fail({ errMsg: 'timeout' }))
      .mockImplementationOnce(req => req.success({ statusCode: 201, data: { id: 'test-2' } }));
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {} }));
    await photo.submit();
    expect(photo.data.message).toContain('第 2 张未保存');
    await Promise.all([photo.submit(), photo.submit()]);
    expect(wx.uploadFile.mock.calls.map(([req]) => req.filePath)).toEqual(['test-camera.jpg', 'test-album.jpg', 'test-album.jpg']);
    expect(wx.request).toHaveBeenCalledTimes(2);
    expect(wx.request.mock.calls[1][0]).toMatchObject({
      method: 'POST', url: 'https://example.invalid/projects/test-a/site-photos/selection',
    });
    expect(wx.request.mock.calls[1][0].data).toEqual({ ids: ['test-1', 'test-2'], action: 'archive' });
    expect(session.backWithMessage).toHaveBeenCalledExactlyOnceWith(photo, '照片已上传至项目首页');
  });

  it.each([1, 2])('整改下发、施工单位回复到复查，校验复查通过的回执状态 %i', async status => {
    const { load, state, wx, page, session } = mini();
    const events = load('lib/rectifications');
    const item = { id: 'test-event', sourceId: 'test-notice', replies: [] };
    state.access.permissions.push('project.event.view', 'project.event.manage');
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { id: item.id, status: 1 } }));
    await events.submitAction(item, '下发整改', { contractorId: 'test-unit' });
    item.assignedAt = '2026-01-01';
    await expect(events.submitAction(item, '回复整改', {})).rejects.toThrow('办理状态已变化');
    state.access.role = 'ext_contractor';
    await events.submitAction(item, '回复整改', { content: '测试-已整改' });
    item.replies.push({ id: 'test-reply', passed: null });
    state.access.role = 'chief';
    expect(events.stageOf(item)).toBe('review');
    const event = page('event');
    Object.assign(event, { id: item.id, item, project: state.project });
    event.setData({ action: events.actionOf(item) });
    const form = page('rectify');
    form.onLoad({ id: item.id });
    await form.submit();
    expect(form.data.errorField).toBe('passed');
    state.views.set('event:test-event', {});
    state.views.set('notice:test-notice', {});
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { id: item.id, status } }));
    form.updateField('passed', true);
    form.updateField('text', '测试-复查确认');
    await form.submit();
    expect(form.data.checked).toBe(true);
    expect(wx.request.mock.calls[2][0].data).toEqual({
      replyId: 'test-reply', passed: true, conclusion: '测试-复查确认', draft: false,
    });
    expect(wx.request.mock.calls.map(([req]) => new URL(req.url).pathname.split('/').pop())).toEqual(['assign', 'reply', 'handle']);
    if (status === 1) {
      expect(form.data.error).toBe('');
      expect(session.backWithMessage).toHaveBeenCalledExactlyOnceWith(form, '已提交', expect.any(Function));
      expect(state.views.has('event:test-event')).toBe(false);
      expect(state.views.has('notice:test-notice')).toBe(false);
      expect(events.actionOf({ ...item, status })).toBe('');
    } else {
      expect(form.data.error).toBe('未收到完整回执，请返回详情核对结果');
      expect(session.backWithMessage).not.toHaveBeenCalled();
      expect(state.views.has('event:test-event')).toBe(true);
      expect(state.views.has('notice:test-notice')).toBe(true);
    }
  });
});

describe('微信现场工作区', () => {
  const event = dataset => ({ currentTarget: { dataset } });
  const time = '2026-01-04T23:00:00.000Z';
  const info = { batchId: 'test-batch', project: '测试-项目', author: '测试-作者', weather: '晴' };
  const photoFiles = [
    { src: 'test-one.jpg', source: 'camera', capturedAt: time, location: '测试-位置' },
    { src: 'test-two.jpg', source: 'album', capturedAt: time },
  ];
  function host() {
    const env = mini();
    env.state.access.permissions.push('project.record.create', 'project.archive.upload');
    const fs = { copyFileSync: vi.fn(), unlinkSync: vi.fn() };
    env.wx.env = { USER_DATA_PATH: 'test-files' };
    env.wx.getFileSystemManager = () => fs;
    env.wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { ...info } }));
    return { ...env, fs };
  }

  it('退出底部弹层的取消、关闭与切走均不注销，重复点确认只发出一次请求', async () => {
    vi.useFakeTimers();
    const { page, load, session } = mini();
    session.request = vi.fn().mockResolvedValue({});
    session.loginPage = vi.fn();
    const user = page('me');
    const def = load('components/ly-feedback/index');
    const feedback = {
      data: { ...def.data }, ...def.methods,
      setData(patch) { Object.assign(this.data, patch); },
    };
    user.selectComponent = () => feedback;
    user.logout();
    expect(feedback.data).toMatchObject({ sheet: true, confirmText: '确认退出', cancelText: '取消', danger: true });
    feedback.cancel();
    feedback.accept();
    expect(feedback.data.open).toBe(false);
    user.logout();
    def.pageLifetimes.hide.call(feedback);
    expect(session.request).not.toHaveBeenCalled();
    expect(session.loginPage).not.toHaveBeenCalled();
    user.logout();
    await Promise.all([feedback.accept(), feedback.accept()]);
    expect(session.request).toHaveBeenCalledExactlyOnceWith('/auth/logout', 'POST');
    expect(session.loginPage).toHaveBeenCalledTimes(1);
    const tpl = readFileSync(path.join(root, 'components/ly-feedback/index.wxml'), 'utf8');
    expect(tpl).toMatch(/<button class="ly-btn cancel-choice [^>]*bindtap="cancel">\{\{cancelText\}\}<\/button>/u);
    expect(tpl).toContain('class="sheet-close" bindtap="cancel"');
  });

  function projectScene() {
    const env = mini();
    const { state, wx } = env;
    const first = { ...state.project, via: 'member', role: 'chief', name: '测试-当前工程' };
    const next = { ...first, projectId: 'test-b', name: '测试-下一项工程' };
    state.me = { ...state.me, projects: [first, next], tenants: [{ tenantId: first.tenantId, tenantName: '测试-单位' }] };
    state.project = first;
    state.access.via = first.via;
    state.session.projectId = first.projectId;
    wx.navigateTo = vi.fn();
    wx.request.mockImplementation(req => {
      const url = new URL(req.url);
      if (url.pathname === '/auth/me') return req.success({ statusCode: 200, data: state.me });
      if (url.pathname === '/projects/test-b/access') {
        return req.success({ statusCode: 200, data: { ...next, permissions: ['project.record.view'] } });
      }
      throw new Error('未预期的测试请求 ' + url.pathname);
    });
    return { ...env, first, next };
  }

  it.each(['dashboard', 'me', 'account'])('从 %s 的首页或我的入口切换项目，核验权限并更新当前项目', async name => {
    const { state, page, load, wx, next } = projectScene();
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue(homeData);
    load('lib/records').overview = vi.fn().mockResolvedValue({ items: [], byStatus: {} });
    const source = page(name);
    if (name === 'account') {
      state.access.permissions = [];
      source.onLoad({});
    }
    await source.onShow();
    try {
      if (name === 'dashboard') source.go(event({ page: 'account' }));
      else source.go(event({ mode: 'projects' }));
      expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual(['/pages/account/account?mode=projects']);
      const chooser = page('account');
      chooser.onLoad({ mode: 'projects' });
      await chooser.onShow();
      expect(chooser.data.projects.map(item => [item.id, item.active])).toEqual([['test-a', true], ['test-b', false]]);
      await chooser.switchProject(event({ id: next.projectId }));
      expect(new URL(wx.request.mock.lastCall[0].url).pathname).toBe('/projects/test-b/access');
      expect(state.session.projectId).toBe('test-b');
      expect(state.project.name).toBe('测试-下一项工程');
      expect(state.access.permissions).toEqual(['project.record.view']);
      expect(wx.reLaunch).toHaveBeenCalledExactlyOnceWith({ url: '/pages/dashboard/dashboard' });
    } finally {
      source.onUnload?.();
    }
  });

  it.each([true, false])('每日记录隐藏项目名，旧入口不可用，记录查看权限=%s', async allowed => {
    const { state, page, session, wx } = projectScene();
    if (!allowed) state.access.permissions = [];
    session.bootstrap = vi.fn().mockResolvedValue(true);
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { items: [], total: 0, byStatus: {} } }));
    const daily = page('index');
    await daily.onShow();
    expect(daily.data.project).toBe('测试-当前工程');
    daily.go(event({ page: 'account', mode: 'projects' }));
    expect(wx.navigateTo).not.toHaveBeenCalled();
    daily.go(event({ page: allowed ? 'calendar' : 'account' }));
    expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual([allowed ? '/pages/calendar/calendar' : '/pages/account/account']);
    const template = readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8');
    expect(template).not.toMatch(/切换项目|data-mode="projects"/);
    expect(template).not.toMatch(/{{\s*project\s*}}/);
    expect(template).toContain('data-page="calendar" bindtap="go">记录日历 〉</view>');
    expect(template).toContain('wx:if="{{total !== null}}" class="field-meta">共 {{total}} 份</text>');
  });

  it.each(['index', 'approval', 'edit', 'record'])('从 %s 直接打开项目选择或触发切换，不读取列表也不换项目', async name => {
    const { state, page, wx, first } = projectScene();
    page(name);
    const chooser = page('account');
    chooser.onLoad({ mode: 'projects' });
    await chooser.onShow();
    expect(chooser.data.projects).toEqual([]);
    chooser.setData({ projects: [{ id: 'test-b' }] });
    await chooser.switchProject(event({ id: 'test-b' }));
    expect(wx.request).not.toHaveBeenCalled();
    expect(state.project).toBe(first);
    expect(state.session.projectId).toBe('test-a');
  });

  it('已有项目时不能直接启动选择页', async () => {
    const { state, page, wx, first } = projectScene();
    const chooser = page('account');
    chooser.onLoad({ mode: 'projects' });
    await chooser.onShow();
    expect(wx.reLaunch).toHaveBeenCalledExactlyOnceWith({ url: '/pages/index/index' });
    expect(chooser.data.projects).toEqual([]);
    expect(wx.request).not.toHaveBeenCalled();
    expect(state.project).toBe(first);
  });

  it('从首页切换时目标权限被撤回，保持原项目并更新列表', async () => {
    const { state, page, wx, first } = projectScene();
    page('dashboard');
    const chooser = page('account');
    chooser.onLoad({ mode: 'projects' });
    await chooser.onShow();
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 403, data: { message: '测试-权限已撤回' } }));
    await chooser.switchProject(event({ id: 'test-b' }));
    expect(state.project).toBe(first);
    expect(state.session.projectId).toBe('test-a');
    expect(chooser.data.projects.map(item => [item.id, item.active])).toEqual([['test-a', true]]);
    expect(wx.reLaunch).not.toHaveBeenCalled();
  });

  it('无当前项目仍可首次选择，列表外项目和服务端撤权均不能切入', async () => {
    const { state, page, wx } = projectScene();
    state.project = null;
    state.access = null;
    delete state.session.projectId;
    const chooser = page('account');
    chooser.onLoad({ mode: 'projects' });
    await chooser.onShow();
    expect(chooser.data.projects.map(item => item.active)).toEqual([false, false]);
    await chooser.switchProject(event({ id: 'test-denied' }));
    expect(wx.request.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/auth/me', '/auth/me']);
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 403, data: { message: '测试-权限已撤回' } }));
    await chooser.switchProject(event({ id: 'test-b' }));
    expect(state.project).toBeNull();
    expect(state.session.projectId).toBeUndefined();
    expect(chooser.data.projects.map(item => item.id)).toEqual(['test-a']);
  });

  it('首页只在显示时省略超长名称，项目切换列表保留完整名称', async () => {
    const { first, page, load, wx } = projectScene();
    const fullName = '测试-超长项目名称-东区一期配套工程及地下车库监理服务（演示）';
    first.name = fullName;
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue(homeData);
    load('lib/records').overview = vi.fn().mockResolvedValue({ items: [], byStatus: {} });
    const dashboard = page('dashboard');
    dashboard.onLoad();
    await dashboard.onShow();
    try {
      expect(dashboard.data.project).toBe(fullName);
      dashboard.go(event({ page: 'account' }));
      expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual(['/pages/account/account?mode=projects']);
      const chooser = page('account');
      chooser.onLoad({ mode: 'projects' });
      await chooser.onShow();
      expect(chooser.data.projects.find(item => item.active).name).toBe(fullName);
    } finally {
      dashboard.onHide();
    }
  });

  it('首页项目名和天气为独立操作区，长名称可收缩，减少动态效果时保留按压反馈', () => {
    const template = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
    const styles = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxss'), 'utf8');
    expect(template).toMatch(/class="project-switch"[^>]*data-page="account"[^>]*aria-label="\{\{project\}\}，切换项目"/);
    expect(template).toContain('bindtap="updateWeather"');
    expect(styles).toMatch(/\.project-switch\s*\{[^}]*min-width: 0;[^}]*min-height: var\(--ly-touch\);/);
    expect(styles).toMatch(/\.home-name\s*\{[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/);
    expect(styles).toMatch(/\.weather\s*\{[^}]*flex: none;[^}]*min-height: var\(--ly-touch\);/);
    expect(styles).toMatch(/@media \(prefers-reduced-motion: no-preference\)\s*\{[^@]*\.project-switch\.pressed\s*\{[^}]*transform: scale\(0\.98\)/);
  });

  it('我的只读取本人状态，权限不足不请求审批、不跳转，切换项目后旧响应不回填', async () => {
    const { page, state, load, session, wx } = mini();
    session.identify = vi.fn().mockResolvedValue(true);
    wx.switchTab = vi.fn();
    const approvals = load('lib/approvals').approvalOverview = vi.fn().mockResolvedValue({ pending: 3 });
    const fetch = load('lib/records').overview = vi.fn().mockResolvedValue({ byStatus: { submitted: 2 } });
    const user = page('me');
    await user.onShow();
    expect(fetch).toHaveBeenCalledExactlyOnceWith({ view: 'mine', page: 1, pageSize: 1 });
    expect(user.data.mine).toEqual({ submitted: 2 });
    expect(approvals).not.toHaveBeenCalled();
    user.visit(event({ page: 'approval' }));
    expect(wx.switchTab).not.toHaveBeenCalled();
    state.access.permissions.push('project.approval.view');
    await user.onShow();
    expect(user.data.pending).toBe(3);
    user.visit(event({ page: 'approval' }));
    expect(wx.switchTab).toHaveBeenCalledWith({ url: '/pages/approval/approval' });
    const old = user.onShow();
    state.project = { ...state.project, projectId: 'test-b' };
    await old;
    expect(user.data.mine).toBeNull();
    expect(user.data.pending).toBeNull();
  });

  it('首页最近填报空提示独立居中，近 30 天入口、记录和失败提示保留各自状态', async () => {
    const { page, load, wx } = mini();
    const records = { date: '2026-01-30', recentFrom: '2026-01-01', reported: 0 };
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({ ...homeData, records });
    load('lib/records').overview = vi.fn()
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [{ id: 'test-recent', summary: '测试-摘要', status: 'submitted' }] })
      .mockRejectedValueOnce(new Error('测试-请求失败'));
    wx.navigateTo = vi.fn();
    const home = page('dashboard');
    try {
      await home.onShow();
      expect(home.data.recent).toEqual([]);
      expect(home.data.recentError).toBe(false);
      home.go(event({ page: 'records', view: 'recent' }));
      expect(wx.navigateTo.mock.calls[0][0].url).toBe('/pages/records/records?view=recent&day=2026-01-30&from=2026-01-01');
      await home.retry();
      expect(home.data.recent.map(row => row.id)).toEqual(['test-recent']);
      await home.retry();
      expect(home.data.recentError).toBe(true);
    } finally {
      home.onHide();
    }
    const template = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
    expect(template).toContain('wx:if="{{!records.reported && !recent.length && !recentError}}" class="field-panel field-sub ly-empty"');
    const css = readFileSync(path.join(root, 'app.wxss'), 'utf8');
    expect(css).toMatch(/\.ly-empty\s*\{[^}]*padding: var\(--ly-space-5\) var\(--ly-gutter-touch\);[^}]*text-align: center;/);
  });

  it.each([true, false])('记录页按新增权限显示操作栏和预留空间，能新增和拍照=%s', async allowed => {
    const { page, state, session, wx } = mini();
    if (allowed) state.access.permissions.push('project.record.create');
    session.bootstrap = vi.fn().mockResolvedValue(true);
    wx.navigateTo = vi.fn();
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { items: [], total: 0, byStatus: {} } }));
    const daily = page('index');
    await daily.onShow();
    expect(daily.data.canCreate).toBe(allowed);
    daily.go(event({ page: 'groups' }));
    daily.go(event({ page: 'photo' }));
    expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual(allowed
      ? ['/pages/groups/groups', '/pages/photo/photo?entry=record'] : []);
    const template = readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8');
    expect(template).toContain("{{canCreate ? 'with-actions' : ''}}");
    expect(template).toContain('wx:if="{{canCreate}}" class="daily-actions field-row"');
  });

  it('记录操作栏紧贴手机导航上沿，宽屏侧栏仅保留底部安全区', () => {
    const dock = readFileSync(path.join(root, 'custom-tab-bar/index.wxss'), 'utf8');
    const offset = dock.match(/\.ly-dock\s*\{[^}]*bottom: ([^;]+);/)[1];
    const css = readFileSync(path.join(root, 'pages/index/index.wxss'), 'utf8');
    const app = readFileSync(path.join(root, 'app.wxss'), 'utf8');
    expect(app).toContain(`--actions-bottom: calc(var(--ly-dock) + ${offset});`);
    expect(css).toContain('bottom: var(--actions-bottom);');
    expect(app).toContain('--ly-button-height: 46px;');
    expect(readFileSync(path.join(root, 'ui/tokens.wxss'), 'utf8')).toContain('--ly-space-3: 12px;');
    expect(css).toContain('padding-bottom: calc(var(--actions-bottom) + var(--ly-button-height) + 2 * var(--ly-space-3));');
    expect(css).toContain('right: var(--dock-side, 0px);');
    expect(app).toMatch(/@media \(min-width: 600px\)[\s\S]*--actions-bottom: env\(safe-area-inset-bottom, 0px\);/);
  });

  it('工程概况无验收和施工投入时使用卡内空提示，不能进入空验收明细', async () => {
    const { page, load, wx } = mini();
    const records = { acceptance: { total: 0 }, resources: null };
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({ records, summary: {} });
    wx.navigateTo = vi.fn();
    const overview = page('overview');
    overview.onLoad();
    await overview.onShow();
    expect(overview.data.records).toEqual(records);
    overview.go(event({ page: 'acceptance' }));
    expect(wx.navigateTo).not.toHaveBeenCalled();
    const template = readFileSync(path.join(root, 'pages/overview/overview.wxml'), 'utf8');
    expect(template).toContain('wx:else class="ly-empty ly-sub">暂无已审批的质量验收记录</view>');
    expect(template).toContain('wx:else class="ly-empty ly-sub">暂无施工进展记录</view>');
    const base = readFileSync(path.join(root, 'ui/base.wxml'), 'utf8');
    expect(base).toContain('<view class="field-panel ly-empty">');
  });

  it('记录页导航预留随查看权限同步增减，隐藏后不占底部空间', async () => {
    const { page, state, session, wx } = mini();
    session.bootstrap = vi.fn().mockResolvedValue(true);
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { items: [], total: 0, byStatus: {} } }));
    const daily = page('index');
    const dock = { setData: vi.fn() };
    daily.getTabBar = () => dock;
    for (const allowed of [true, false, true]) {
      state.access.permissions = allowed ? ['project.home.view', 'project.record.view'] : ['project.home.view'];
      await daily.onShow();
      expect(daily.data.canView).toBe(allowed);
      expect(dock.setData.mock.lastCall[0].visible).toBe(allowed);
      expect(daily.data.dockVisible).toBe(allowed);
    }
    const app = JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8'));
    for (const tab of app.tabBar.list) {
      const template = readFileSync(path.join(root, tab.pagePath + '.wxml'), 'utf8');
      expect(template).toContain("{{dockVisible ? 'has-dock' : ''}}");
    }
  });

  it.each([
    ['edit', 'kind && !loading && !comparing'],
    ['event', 'action && !loading && !error && !stale'],
    ['record', 'title && !loading && !error && !stale && (editable || reviewable || voidApplication)'],
  ])('%s 页面仅在底部操作可见时预留按钮高度', (name, condition) => {
    const template = readFileSync(path.join(root, 'pages', name, name + '.wxml'), 'utf8');
    expect(template).toContain("{{" + condition + " ? 'has-foot' : ''}}");
  });

  it('编辑页核对内容相同时沿用卡内空提示并保留附件提醒', () => {
    const template = readFileSync(path.join(root, 'pages/edit/edit.wxml'), 'utf8');
    expect(template).toContain('wx:if="{{!changes.length}}" class="ly-empty ly-sub">填写内容相同，请核对项目最新附件。</view>');
  });

  it('固定操作栏和滚动区共用按钮高度、安全区和内容间距', () => {
    const app = readFileSync(path.join(root, 'app.wxss'), 'utf8');
    const forms = readFileSync(path.join(root, 'ui/forms.wxss'), 'utf8');
    expect(app).toContain('--ly-button-height: 46px;');
    expect(app).toContain('--ly-foot-safe: max(20px, env(safe-area-inset-bottom, 0px));');
    expect(app).toContain('padding-bottom: calc(var(--foot-height, var(--ly-button-height)) + var(--ly-space-3) + var(--ly-foot-safe));');
    expect(forms).toMatch(/\.ly-foot\s*\{[^}]*padding: var\(--ly-space-3\) var\(--ly-gutter-touch\) var\(--ly-foot-safe\);/);
    // 底栏背景会盖住滚动内容，不允许点击穿透到下方的记录操作。
    expect(forms).not.toMatch(/\.ly-foot\s*\{[^}]*pointer-events:\s*none/);
    expect(forms).toMatch(/button\.ly-btn\s*\{[^}]*height: var\(--ly-button-height\);/);
  });

  it('从预览进入整理再返回，整理只预留普通操作栏，照片条随预览恢复', async () => {
    const { page } = host();
    const camera = page('photo');
    await camera.onLoad({ entry: 'record' });
    camera.append(photoFiles.map(photo => ({ ...photo })));
    camera.review();
    camera.arrange();
    expect(camera.data.organizing).toBe(true);
    expect(camera.data.photos).toHaveLength(2);
    camera.cancelArrange();
    expect(camera.data.organizing).toBe(false);
    expect(camera.data.review).toBe(true);
    const template = readFileSync(path.join(root, 'pages/photo/photo.wxml'), 'utf8');
    expect(template).toContain("{{organizing ? 'has-foot' : !loading && !error ? 'has-foot camera-page' : ''}}");
    const css = readFileSync(path.join(root, 'pages/photo/photo.wxss'), 'utf8');
    expect(css).toContain('--foot-height: calc(var(--action-height, var(--shutter-size)) + var(--roll-height, 0px));');
    expect(css).toContain('--roll-height: calc(var(--shot-size) + 2 * var(--ly-space-1) + var(--ly-space-3));');
  });

  it('周卡、日历、普通拍摄、进度照分开，归档受上传权限限制', async () => {
    const { page, state, load, wx } = mini();
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({
      ...homeData, records: { date: '2026-01-06', weekFrom: '2026-01-05' },
    });
    wx.navigateTo = vi.fn();
    state.access.permissions.push('project.record.create');
    const home = page('dashboard');
    home.refreshWeather = vi.fn();
    await home.onShow();
    home.go(event({ page: 'records', view: 'week' }));
    home.go(event({ page: 'calendar' }));
    home.go(event({ page: 'photo' }));
    home.go(event({ page: 'photo', view: 'progress' }));
    expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual([
      '/pages/records/records?view=week&day=2026-01-06&from=2026-01-05',
      '/pages/calendar/calendar', '/pages/photo/photo?entry=record',
    ]);
    state.access.permissions.push('project.archive.upload');
    home.go(event({ page: 'photo', view: 'progress' }));
    expect(wx.navigateTo.mock.calls[3][0].url).toBe('/pages/photo/photo?entry=progress');
    home.onHide();
  });

  it('个人待批按本人和状态查询，本周只查已填报，全部计数排除作废', async () => {
    const { page, wx } = mini();
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {
      items: [], total: 0, byStatus: { draft: 1, voided: 3, submitted: 2 }, pageSize: 20,
    } }));
    const list = page('records');
    list.onLoad({ view: 'minePending' });
    await list.onShow();
    expect(list.listParams()).toEqual({ view: 'mine', status: 'submitted', pageSize: 20 });
    expect(list.data.allCount).toBe(3);
    const week = page('records');
    week.onLoad({ view: 'week', day: '2026-01-06', from: '2026-01-05' });
    await week.onShow();
    expect(week.listParams()).toEqual({ view: 'reported', from: '2026-01-05', to: '2026-01-06', pageSize: 20 });
  });

  it('暂存照片跨账号、项目不可见，复制失败不覆盖原组，关闭项目后不可恢复', async () => {
    const { page, state, load, fs } = host();
    const camera = page('photo');
    await camera.onLoad({ entry: 'record' });
    expect(camera.data.scene.category).toBe('inspection.safety');
    camera.append(photoFiles.slice(0, 1));
    expect(camera.checkpoint()).toBe(true);
    const storage = load('lib/camera-drafts');
    const first = storage.readBatch(info.batchId);
    expect(first.photos).toHaveLength(1);
    camera.append(photoFiles.slice(1));
    fs.copyFileSync.mockImplementationOnce(() => { throw new Error('测试-空间不足'); });
    expect(camera.checkpoint()).toBe(false);
    expect(camera.data.photos).toHaveLength(2);
    expect(storage.readBatch(info.batchId)).toEqual(first);
    expect(fs.unlinkSync).not.toHaveBeenCalled();
    for (const [object, key] of [[state.me.user, 'id'], [state.project, 'tenantId'], [state.project, 'projectId']]) {
      const old = object[key];
      object[key] = '测试-另一范围';
      expect(storage.batches()).toEqual([]);
      expect(storage.readBatch(info.batchId)).toBeNull();
      object[key] = old;
    }
    state.project.status = 'closed';
    expect(storage.readBatch(info.batchId)).toBeNull();
  });

  it('关闭相机后从本机恢复上传，沿用原批次，回执确认后清理文件', async () => {
    const { page, load, wx, fs } = host();
    const camera = page('photo');
    await camera.onLoad({ entry: 'progress' });
    camera.append(photoFiles.map(photo => ({ ...photo })));
    camera.review();
    wx.uploadFile.mockImplementationOnce(req => req.success({ statusCode: 201, data: { id: 'test-1' } }))
      .mockImplementationOnce(req => req.fail({ errMsg: 'timeout' }))
      .mockImplementationOnce(req => req.success({ statusCode: 201, data: { id: 'test-2' } }));
    await camera.submit();
    expect(camera.data.completed).toBe(1);
    camera.onUnload();
    const local = page('records');
    local.onLoad({ view: 'local' });
    await local.onShow();
    expect(local.data.drafts[0].value).toBe('待续传 1/2');
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { ...info, batchId: 'test-new' } }));
    const continued = page('photo');
    await continued.onLoad({ batch: info.batchId });
    expect(continued.data).toMatchObject({ review: true, started: true, completed: 1 });
    await continued.submit();
    expect(wx.uploadFile.mock.calls.map(([req]) => {
      const meta = JSON.parse(req.formData.metadata);
      return [meta.id, meta.position];
    })).toEqual([['test-batch', 0], ['test-batch', 1], ['test-batch', 1]]);
    expect(wx.request.mock.calls.at(-1)[0].data).toEqual({ ids: ['test-1', 'test-2'], action: 'archive' });
    expect(load('lib/camera-drafts').batches()).toEqual([]);
    expect(fs.unlinkSync).toHaveBeenCalledTimes(2);
  });

  it('审批跨页检索，保留同一原单的两份单据，历史按本人查询，只读不可打开作废', async () => {
    const { page, load, state, wx } = mini();
    state.access.permissions.push('project.approval.view');
    const row = { id: 'test-a', key: 'test-a', title: '测试-记录', fields: [] };
    load('lib/approvals').approvalOverview = vi.fn().mockResolvedValue({
      total: 2, items: [row], pageSize: 1, voids: [row],
      forms: ['test-doc1', 'test-doc2'].map(key => ({ ...row, key, notice: key })),
    });
    load('lib/approvals').pendingRecords = vi.fn().mockResolvedValue({
      total: 2, pageSize: 1, items: [{ ...row, id: 'test-b', key: 'test-b', fields: [{ value: '测试-乙' }] }],
    });
    const approval = page('approval');
    await approval.onShow();
    expect(approval.data.project).toBe(state.project.name);
    const template = readFileSync(path.join(root, 'pages/approval/approval.wxml'), 'utf8');
    expect(template).not.toMatch(/{{\s*project\s*}}/);
    expect(template).toMatch(/class="ly-page field-page [^"]*">\s*<view class="field-row" role="tablist">/);
    expect(approval.data.rows.map(item => item.id)).toEqual(['records-test-a', 'forms-test-doc1', 'forms-test-doc2']);
    approval.switchQueue(event({ queue: 'voids' }));
    expect(approval.data.queue).toBe('all');
    approval.setData({ query: '测试-乙' });
    await approval.applyFilter();
    expect(approval.data.rows.map(item => item.recordId)).toEqual(['test-b']);
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      items: [{ id: 'test-log', targetType: 'daily_record', decision: 'approved', sourceRecordId: 'test-a',
        decidedAt: time, typeLabel: '测试-巡视' }], total: 1,
    } }));
    await approval.switchTab(event({ mode: 'handled' }));
    expect(wx.request.mock.calls[0][0].data).toEqual({ view: 'myField', page: 1, pageSize: 20 });
    expect(approval.data.rows[0].status).toBe('已通过');
    state.access.permissions = ['project.record.view'];
    expect(approval.canLoad()).toBe(false);
    await approval.retry();
    expect(wx.request).toHaveBeenCalledTimes(1);
  });

  it('整改支持逾期和单位组合筛选，施工单位没有下发入口，只查本单位收件', async () => {
    const { page, state, wx } = mini();
    state.access = { role: 'ext_contractor', permissions: ['project.home.view'] };
    const notice = { reason: '测试-整改', assignedAt: time, dueAt: time, status: 0, contractor: '测试-单位' };
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { rectifications: [
      { ...notice, id: 'test-1', overdue: true }, { ...notice, id: 'test-2', overdue: false },
      { ...notice, id: 'test-3', overdue: true, contractor: '测试-其他' },
    ] } }));
    const list = page('rectifications');
    list.onLoad({ stage: 'waiting' });
    await list.onShow();
    expect(list.data.tabs.map(item => item.code)).toEqual(['notices', 'waiting', 'review', 'completed_notices']);
    list.setData({ query: '测试-单位' });
    await list.toggleLate();
    expect(list.data.rows.map(row => row.id)).toEqual(['test-1']);
    expect(wx.request.mock.calls.map(([req]) => new URL(req.url).pathname)).toEqual(['/projects/test-a/home', '/projects/test-a/home']);
    state.access.permissions = [];
    expect(list.canLoad()).toBe(false);
    await list.retry();
    expect(wx.request).toHaveBeenCalledTimes(2);
  });

  it('拆分照片保留两批独立文件，开始上传后不能再分组', async () => {
    const { page, load, wx, fs } = host();
    const camera = page('photo');
    await camera.onLoad({ entry: 'record' });
    camera.append(photoFiles.map(photo => ({ ...photo })));
    camera.review();
    camera.arrange();
    camera.pickShot(event({ index: 0 }));
    camera.inputPart({ detail: { value: '测试-新部位' } });
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { ...info, batchId: 'test-new' } }));
    await camera.separate();
    expect(camera.data.scene.part).toBe('测试-新部位');
    const storage = load('lib/camera-drafts');
    expect(storage.batches()).toHaveLength(2);
    expect(storage.readBatch('test-new').photos[0].source).toBe('camera');
    expect(storage.readBatch(info.batchId).photos[0].source).toBe('album');
    expect(fs.copyFileSync).toHaveBeenCalledTimes(2);
    camera.setData({ started: true });
    camera.arrange();
    expect(camera.data.organizing).toBe(false);
    storage.discardBatch('test-new');
    expect(storage.readBatch(info.batchId).photos).toHaveLength(1);
    expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
  });

  it('拆分原组写入失败时撤销新组并保留两张照片', async () => {
    const { page, load, wx, fs } = host();
    const camera = page('photo');
    await camera.onLoad({ entry: 'record' });
    camera.append(photoFiles.map(photo => ({ ...photo })));
    camera.review();
    camera.arrange();
    camera.pickShot(event({ index: 1 }));
    camera.inputPart({ detail: { value: '测试-部位' } });
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { ...info, batchId: 'test-new' } }));
    fs.copyFileSync.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('测试-空间不足'); });
    await camera.separate();
    expect(load('lib/camera-drafts').batches()).toEqual([]);
    expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
    expect(camera.data.photos.map(photo => photo.src)).toEqual(['test-one.jpg', 'test-two.jpg']);
    expect(camera.data.message).toContain('暂存失败');
  });

  it('验收通过率进入同一统计日期范围，显示验收结果，撤权后阻断', async () => {
    const { page, state, wx, load } = mini();
    const records = { date: '2026-01-05', recentFrom: '2025-12-07', acceptance: { total: 1 } };
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({ records, summary: {} });
    wx.navigateTo = vi.fn();
    const overview = page('overview');
    overview.onLoad();
    await overview.onShow();
    overview.go(event({ page: 'acceptance' }));
    expect(wx.navigateTo.mock.calls[0][0].url).toBe('/pages/records/records?view=acceptance&day=2026-01-05&from=2025-12-07');
    const list = page('records');
    list.onLoad({ view: 'acceptance', day: records.date, from: records.recentFrom });
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {
      total: 1, pageSize: 20, byStatus: { approved: 1 },
      items: [{ id: 'test-a', groupCode: 'acceptance', subType: 'unit', summary: '测试-部位',
        recordDate: records.date, status: 'approved', acceptanceResult: 'fail' }],
    } }));
    await list.onShow();
    expect(list.listParams()).toEqual({ view: 'acceptance', from: records.recentFrom, to: records.date, pageSize: 20 });
    expect(list.data.sections[0].rows[0].subtitle).toBe('验收不通过 · 测试-部位');
    state.access.permissions = ['project.record.view'];
    overview.go(event({ page: 'acceptance' }));
    expect(wx.navigateTo).toHaveBeenCalledTimes(1);
  });

  it('日历把本机标记与服务器计数分开，切换日期清除旧暂存行', async () => {
    const { page, state, wx, load } = mini();
    state.access.permissions.push('project.record.create');
    state.date = '2026-01-05';
    const editor = load('lib/record-editor');
    editor.keepLocal(editor.editRow('construction', 'environment'));
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {
      total: 0, items: [], pageSize: 20, byDate: { '2026-01-06': 2 },
    } }));
    const calendar = page('calendar');
    await calendar.onLoad();
    expect(calendar.data.localDays).toEqual({ '2026-01-05': true });
    expect(calendar.data.localRows).toHaveLength(1);
    expect(calendar.data.cells.find(cell => cell.date === state.date).count).toBe(0);
    await calendar.choose(event({ date: '2026-01-06' }));
    expect(calendar.data.localRows).toEqual([]);
    expect(calendar.data.cells.find(cell => cell.date === '2026-01-06').count).toBe(2);
  });

  it('列表图片只展示当前账号、项目的附件预览，过期响应不会回填', async () => {
    const { state, load } = mini();
    const download = load('lib/record-editor').downloadAttachment = vi.fn().mockResolvedValue('test-preview.jpg');
    const def = load('components/record-cover/index');
    const cover = { ...def.methods, data: { file: 'test-file' }, setData(data) { Object.assign(this.data, data); } };
    def.lifetimes.attached.call(cover);
    await cover.show();
    expect(cover.data.src).toBe('test-preview.jpg');
    cover.failed();
    const pending = cover.show();
    state.project = { ...state.project, projectId: 'test-b' };
    await pending;
    expect(cover.data.src).toBe('');
    await cover.show();
    expect(download).toHaveBeenCalledTimes(2);
  });

  it('每日记录默认优先显示本人待完善，切换全部后按日分组，保留本机修改提示', async () => {
    const { page, state, session, wx } = mini();
    session.bootstrap = vi.fn().mockResolvedValue(true);
    state.access.permissions.push('project.record.update_own');
    const rows = ['approved', 'returned'].map((status, index) => ({
      id: 'test-' + index, status, summary: '测试-事项', recordDate: '2026-01-05',
      groupCode: 'inspection', subType: 'safety', createdByMe: true,
    }));
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {
      items: rows, total: 2, pageSize: 20, byStatus: { approved: 1, returned: 1 },
    } }));
    const list = page('index');
    list.drafts = () => [{ recordId: 'test-1' }];
    await list.onShow();
    expect(list.data.sections.map(item => item.title)).toEqual(['待我完善', '其他记录']);
    expect(list.data.sections[0].rows[0].modified).toBe(true);
    await list.switchRange(event({ range: 'all' }));
    expect(list.data.sections[0].title).toBe('2026-01-05');
    expect(list.data.sections[0].rows.map(row => row.modified)).toEqual([false, true]);
    expect(list.data.allCount).toBe(2);
  });
});
