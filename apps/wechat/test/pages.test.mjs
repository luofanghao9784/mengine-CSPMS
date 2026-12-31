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
    expect(template).toContain('data-page="calendar" bindtap="go">记录日历<view class="ly-chev"/></view>');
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

  it('首页项目名和天气为独立操作区，长名称可收缩，减少动态效果时保留按压反馈', () => {
    const template = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
    const styles = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxss'), 'utf8');
    expect(template).toMatch(/class="project-switch"[^>]*data-page="account"[^>]*aria-label="\{\{project\}\}，切换项目"/);
    expect(template).toContain('bindtap="updateWeather"');
    expect(styles).toMatch(/\.project-switch\s*\{[^}]*min-width: 0;[^}]*min-height: var\(--ly-touch\);/);
    expect(styles).toMatch(/\.home-name\s*\{[^}]*-webkit-line-clamp: 2;/);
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

  it.each([true, false])('首页单独展示现场操作，保留今日填报入口，能填报=%s', async allowed => {
    const { page, state, load, wx } = mini();
    const records = { date: '2026-01-30', today: 2 };
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({ ...homeData, records });
    if (allowed) state.access.permissions.push('project.record.create', 'project.event.view');
    wx.navigateTo = vi.fn();
    const home = page('dashboard');
    home.refreshWeather = vi.fn();
    try {
      await home.onShow();
      expect(home.data.canCreate).toBe(allowed);
      expect(home.data.shortcuts.map(item => item.page)).toEqual(
        allowed ? ['calendar', 'records', 'rectifications'] : ['calendar', 'records']);
      expect(home.data.tasks).toEqual([]);
      home.go(event({ page: 'groups' }));
      home.go(event({ page: 'photo' }));
      home.go(event({ page: 'records', view: 'reported' }));
      expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual([
        ...(allowed ? ['/pages/groups/groups', '/pages/photo/photo?entry=record'] : []),
        '/pages/records/records?view=reported&day=2026-01-30',
      ]);
      if (allowed) expect(state.date).toBe('2026-01-30');
      const template = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
      const actions = template.match(/<view wx:if="{{canCreate}}" class="site-actions">([\s\S]*?)<\/view>/);
      expect(actions).not.toBeNull();
      expect(actions[1].match(/data-page="[^"]+"/g)).toEqual(['data-page="groups"', 'data-page="photo"']);
    } finally {
      home.onHide();
    }
  });

  it('首页待办优先，展开后可分别进入项目草稿和对应整改阶段', async () => {
    const { page, state, load, wx } = mini();
    state.access.permissions.push('project.record.create', 'project.record.update_own', 'project.approval.view',
      'project.approval.decide', 'project.event.view', 'project.event.manage');
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({
      ...homeData, summary: { events: { review: 2, dispatch: 4 } },
    });
    load('lib/records').overview = vi.fn(async ({ view }) => ({ total: view === 'mineDraft' ? 3 : 1 }));
    load('lib/approvals').approvalOverview = vi.fn(async () => ({ pending: 6 }));
    wx.navigateTo = vi.fn();
    const home = page('dashboard');
    home.refreshWeather = vi.fn();
    try {
      await home.onShow();
      expect(home.data.tasks.map(item => [item.label, item.n])).toEqual([
        ['退回修改', 1], ['待我审批', 6], ['复查整改', 2], ['待下发', 4], ['项目草稿', 3],
      ]);
      home.toggleTasks();
      expect(home.data.expanded).toBe(true);
      for (const i of [2, 3, 4]) home.go(event(home.data.tasks[i]));
      expect(wx.navigateTo.mock.calls.map(([req]) => req.url)).toEqual([
        '/pages/rectifications/rectifications?stage=review',
        '/pages/rectifications/rectifications?stage=dispatch',
        '/pages/records/records?view=mineDraft',
      ]);
      home.toggleTasks();
      expect(home.data.expanded).toBe(false);
      home.setData({ motion: true });
      home.changeSlide({ detail: { source: 'touch', current: 1 } });
      expect([home.data.held, home.data.slide]).toEqual([true, 1]);
      home.toggleMotion();
      expect(home.data.held).toBe(false);
      const template = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
      expect(template).toMatch(/wx:if="{{tasks.length}}"[\s\S]*我的待办[\s\S]*expanded \|\| index < 4[\s\S]*class="site-actions"/);
    } finally {
      home.onHide();
    }
  });

  it('最近填报只展示类型、状态和简短摘要，保留封面、详情及完整列表的填报信息', async () => {
    const { page, load, wx } = mini();
    const records = { date: '2026-01-05', recentFrom: '2025-12-07', reported: 2 };
    const row = {
      id: 'test-photo', groupCode: 'inspection', subType: 'quality', status: 'approved', coverId: 'test-cover',
      summary: '测试-楼梯｜模板安装｜检查拼缝', createdByName: '测试-甲', recordDate: records.date, createdAt: time,
    };
    load('lib/project-home').loadProjectHome = vi.fn().mockResolvedValue({ ...homeData, records });
    load('lib/records').overview = vi.fn().mockResolvedValue({
      items: [row, { ...row, id: 'test-empty', summary: '', status: 'submitted' }],
    });
    wx.navigateTo = vi.fn();
    const home = page('dashboard');
    try {
      await home.onShow();
      expect(home.data.recent.map(item => [item.title, item.value, item.subtitle, item.meta])).toEqual([
        ['质量巡视', '已通过', '测试-楼梯 · 模板安装', ''], ['质量巡视', '待审批', '', ''],
      ]);
      expect(home.data.recent[0].coverId).toBe('test-cover');
      expect(home.data.recent.map(item => item.statusText)).toEqual(['已生效', '待审批']);
      expect(home.data.recent.map(item => item.brief)).toEqual(['测试-楼梯', '']);
      const dashboard = readFileSync(path.join(root, 'pages/dashboard/dashboard.wxml'), 'utf8');
      expect(dashboard).toContain('is="fieldCards" data="{{rows:recent,theme,compact:true}}"');
      const cards = readFileSync(path.join(root, 'ui/base.wxml'), 'utf8').split('<template name="fieldCards">')[1].split('</template>')[0];
      expect(cards).toContain('<record-cover wx:if="{{item.coverId}}"');
      expect(cards).not.toContain('<image');
      expect(cards.match(/\{\{item\.meta\}\}/g)).toEqual(['{{item.meta}}']);
      expect(cards).toContain('{{compact ? item.brief : item.subtitle}}');
      expect(cards).toContain('aria-label="{{item.title}} {{item.subtitle}} {{item.statusText}} {{item.meta}}');
      home.openCell(event({ id: row.id }));
      expect(wx.navigateTo.mock.calls[0][0].url).toBe('/pages/record/record?id=test-photo');
      expect(load('pages/records/list').listCell(row).meta).toBe('测试-甲 · 2026-01-05 · 07:00');
    } finally {
      home.onHide();
    }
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

  async function batchPage(canDecide = true) {
    const env = mini();
    const { page, load, state } = env;
    state.access.permissions.push('project.approval.view');
    if (canDecide) state.access.permissions.push('project.approval.decide');
    const rows = ['test-a', 'test-b'].map(id => ({ id, key: id, title: '测试-' + id, fields: [] }));
    const overview = load('lib/approvals').approvalOverview = vi.fn().mockResolvedValue({
      total: 2, items: rows, pageSize: 20, forms: [{ ...rows[0], key: 'test-form', notice: 'test-form' }], voids: [rows[1]],
    });
    const pendingRecords = load('lib/approvals').pendingRecords = vi.fn();
    const approval = page('approval');
    const notify = vi.fn();
    const confirm = vi.fn(({ success }) => success({ confirm: true }));
    approval.selectComponent = () => ({ notify, confirm });
    await approval.onShow();
    return { ...env, approval, confirm, notify, overview, pendingRecords };
  }

  it('待审批记录使用记录日期和填报人，摘要不重复标题，仍可按分组查询并打开原记录', async () => {
    const { page, state, session, wx } = mini();
    state.access.permissions.push('project.approval.view');
    const item = { id: 'test-one', typeLabel: '巡视检查 / 安全巡视', createdByName: '测试-安全员',
      recordDate: '2026-01-03', submittedAt: time, summary: '安全巡视｜测试-东区｜临时用电｜检查配电箱' };
    session.projectRequest = vi.fn(async route => {
      if (route === '/approvals/instant') return { items: [] };
      if (route === '/approvals/pending') return { total: 1, items: [item] };
      throw new Error('未预期的查询 ' + route);
    });
    wx.navigateTo = vi.fn();
    const approval = page('approval');
    await approval.onShow();
    expect(approval.data.rows[0]).toMatchObject({
      title: '安全巡视', author: '测试-安全员', recordDate: '2026-01-03', preview: '测试-东区 · 临时用电',
      summary: item.summary,
    });
    expect(approval.data.multipleQueues).toBe(false);
    approval.setData({ query: '巡视检查' });
    await approval.applyFilter();
    expect(approval.data.rows.map(row => row.recordId)).toEqual(['test-one']);
    approval.openCell(event({ id: 'records-test-one' }));
    expect(wx.navigateTo.mock.calls[0][0].url).toBe('/pages/record/record?id=test-one');
  });

  it.each([true, false])('按日期和事项分段，单据可查原单，作废信息只给总监，审批权限=%s', async canDecide => {
    const { page, state, session, wx } = mini();
    state.access.permissions.push('project.approval.view');
    if (canDecide) state.access.permissions.push('project.approval.decide');
    const items = ['2026-01-05', '2026-01-05', '2026-01-04'].map((recordDate, i) => ({
      id: 'test-r' + i, typeLabel: '巡视检查 / 安全巡视', recordDate, createdByName: '测试-甲', summary: '测试-部位' + i,
    }));
    session.projectRequest = vi.fn(async route => {
      if (route === '/approvals/pending') return { total: 3, items };
      if (route === '/approvals/instant') return {
        items: [{ recordId: 'test-r1', id: 'test-note', kind: 'notice', reason: '测试-需复核',
          recipient: '测试-单位', createdByName: '测试-乙', createdAt: time }],
        voids: [{ recordId: 'test-r2', id: 'test-void', title: '测试-作废项', applicant: '测试-丙',
          reason: '测试-重复录入', recordDate: '2026-01-04' }],
      };
      if (route === '/approvals/logs') return { total: 1, items: [{ id: 'test-history', targetType: 'daily_record',
        typeLabel: '测试-原单', targetSummary: '测试-东区｜测试-安全', decision: 'returned',
        reason: '测试-补充照片', decidedAt: time, targetDeleted: true, sourceRecordId: null }] };
      throw new Error('未预期的查询 ' + route);
    });
    wx.navigateTo = vi.fn();
    const approval = page('approval');
    await approval.onShow();
    const { rows } = approval.data;
    expect(approval.data.multipleQueues).toBe(true);
    expect(approval.data.pendingTotal).toBe(canDecide ? 5 : 4);
    expect(rows.slice(0, 3).map(row => row.section)).toEqual(['2026-01-05', '2026-01-05', '2026-01-04']);
    expect(rows[3]).toMatchObject({ section: '关联单据', title: '测试-需复核', author: '测试-乙', preview: '监理通知单 · 测试-单位' });
    expect(rows.length).toBe(canDecide ? 5 : 4);
    if (canDecide) expect(rows[4]).toMatchObject({ section: '作废申请', title: '测试-作废项', author: '测试-丙', preview: '测试-重复录入' });
    approval.setData({ query: '测试-单位' });
    await approval.applyFilter();
    expect(approval.data.rows.map(row => row.id)).toEqual(['forms-test-note']);
    approval.openCell(event({ id: 'forms-test-note' }));
    expect(wx.navigateTo.mock.calls[0][0].url).toBe('/pages/record/record?id=test-r1&notice=test-note');
    await approval.switchTab(event({ mode: 'handled' }));
    expect(approval.data.rows[0]).toMatchObject({ section: '2026-01-05', status: '已退回', type: '原单已删除',
      archivedSummary: '测试-东区\n测试-安全', preview: '测试-东区 · 测试-安全', reason: '测试-补充照片' });
    approval.openCell(event({ id: 'test-history' }));
    expect(wx.navigateTo).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('审批摘要按段展示，保留原文和只读边界，审批权限=%s', async canDecide => {
    const { approval, overview } = await batchPage(canDecide);
    const summaries = ['测试-东区｜ 钢筋绑扎 ｜ 测试-核查保护层｜测试-复核', '测试-单句 | 手填', '', undefined];
    const items = summaries.map((summary, i) => ({
      id: 'test-' + i, key: 'test-' + i, title: '测试-巡视', summary,
      fields: [{ label: '填报人', value: '测试-填报人' }],
    }));
    overview.mockResolvedValue({ total: items.length, items, pageSize: 20, forms: [], voids: [] });
    await approval.retry();
    expect(approval.data.rows.map(row => row.summaryParts.map(part => part.text))).toEqual([
      ['测试-东区', '钢筋绑扎', '测试-核查保护层', '测试-复核'], ['测试-单句 | 手填'], [], [],
    ]);
    expect(approval.data.rows.map(row => row.summary)).toEqual(summaries);
    expect(approval.data.rows.map(row => row.preview)).toEqual(['测试-东区 · 钢筋绑扎', '测试-单句 | 手填', '', '']);
    expect(approval.data.rows[0].fields).toEqual([{ label: '填报人', value: '测试-填报人' }]);
    approval.toggleBatch();
    expect(approval.data.batch).toBe(canDecide);
    if (canDecide) {
      approval.openCell(event({ id: 'records-test-0' }));
      expect(approval.data.selected).toEqual({ 'records-test-0': true });
      approval.toggleBatch();
      expect(approval.data.selectedCount).toBe(0);
    }
    expect(approval.data.rows[0].summaryParts[2]).toEqual({ index: 2, text: '测试-核查保护层' });
  });

  it('总监全选仅通过已加载的每日记录，核对数量、阻止重复提交并刷新缓存', async () => {
    const { approval, wx, state, confirm, notify, overview } = await batchPage();
    const dock = { setData: vi.fn() };
    approval.getTabBar = () => dock;
    approval.toggleBatch();
    expect(dock.setData).toHaveBeenCalledWith({ visible: false });
    approval.openCell(event({ id: 'forms-test-form' }));
    approval.openCell(event({ id: 'voids-test-b' }));
    expect(approval.data.selectedCount).toBe(0);
    approval.toggleAll();
    expect(approval.data.selectedCount).toBe(2);
    confirm.mockImplementationOnce(({ success }) => success({ confirm: false }));
    await approval.approveBatch();
    expect(wx.request).not.toHaveBeenCalled();
    state.views.set('record:test-a', {});
    state.views.set('log:test-b', {});
    overview.mockResolvedValueOnce({ total: 0, items: [], forms: [], voids: [], pageSize: 20 });
    let finish;
    wx.request.mockImplementationOnce(req => { finish = () => req.success({ statusCode: 200, data: { approvedCount: 2 } }); });
    const pending = approval.approveBatch();
    await approval.approveBatch();
    expect(confirm.mock.calls[1][0].title).toBe('通过所选 2 条每日记录？');
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(wx.request.mock.calls[0][0]).toMatchObject({
      url: 'https://example.invalid/projects/test-a/approvals/approve', method: 'POST',
      data: { targetType: 'daily_record', ids: ['test-a', 'test-b'], expectedStatus: 'submitted' },
    });
    finish();
    await pending;
    expect(approval.data.batch).toBe(false);
    expect(approval.data.pendingTotal).toBe(0);
    expect(approval.data.rows).toEqual([]);
    expect(state.views.has('record:test-a')).toBe(false);
    expect(state.views.has('log:test-b')).toBe(false);
    expect(notify).toHaveBeenCalledWith('已通过 2 条每日记录', 'success', '');
  });

  it('批量退回共用原因，空原因拦截，取消保留选择，实际请求只包含勾选的记录', async () => {
    const { approval, wx, notify } = await batchPage();
    approval.toggleBatch();
    approval.openCell(event({ id: 'records-test-b' }));
    expect(approval.data.selected).toEqual({ 'records-test-b': true });
    approval.startReturn();
    approval.cancelReturn();
    expect(approval.data.selectedCount).toBe(1);
    approval.toggleAll();
    approval.startReturn();
    approval.inputReason({ detail: { value: '  ' } });
    await approval.returnBatch();
    expect(wx.request).not.toHaveBeenCalled();
    approval.inputReason({ detail: { value: '  测试-补充资料  ' } });
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      returnedCount: 2, decision: 'returned', reason: '测试-补充资料',
    } }));
    await approval.returnBatch();
    expect(wx.request.mock.calls[0][0]).toMatchObject({
      url: 'https://example.invalid/projects/test-a/approvals/return', method: 'POST',
      data: { targetType: 'daily_record', ids: ['test-a', 'test-b'], expectedStatus: 'submitted', reason: '测试-补充资料' },
    });
    expect(approval.data.selectedCount).toBe(0);
    expect(approval.data.reason).toBe('');
    expect(notify).toHaveBeenCalledWith('已退回 2 条每日记录', 'success', '');
  });

  it('只读、切换筛选或确认时项目变更，均不能提交旧选择', async () => {
    const { approval, wx, state, confirm } = await batchPage(false);
    approval.toggleBatch();
    approval.toggleAll();
    await approval.approveBatch();
    expect(approval.data.batch).toBe(false);
    expect(approval.data.canDecide).toBe(false);
    const template = readFileSync(path.join(root, 'pages/approval/approval.wxml'), 'utf8');
    expect(template).toContain('wx:if="{{canDecide && !handled && hasBatchRows}}"');
    expect(template).toContain('aria-checked="{{batch ? !!selected[entry.id] : undefined}}"');
    expect(template).toContain('role="heading" aria-level="2">{{entry.section}}</view>');
    state.access.permissions.push('project.approval.decide');
    await approval.onShow();
    approval.toggleBatch();
    approval.toggleAll();
    await approval.switchQueue(event({ queue: 'forms' }));
    expect(approval.data.selectedCount).toBe(0);
    expect(approval.data.hasBatchRows).toBe(false);
    await approval.switchQueue(event({ queue: 'records' }));
    approval.toggleBatch();
    approval.toggleAll();
    confirm.mockImplementationOnce(({ success }) => {
      state.project = { ...state.project, projectId: 'test-other' };
      success({ confirm: true });
    });
    await approval.approveBatch();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(wx.request).not.toHaveBeenCalled();
  });

  it('多页勾选不带入后来加载的记录，最多选 50 条，切换到历史后取消多选', async () => {
    const { approval, wx, notify, overview, pendingRecords } = await batchPage();
    const items = Array.from({ length: 51 }, (_, index) => ({
      id: 'test-' + index, key: 'test-' + index, fields: [], title: '测试-巡视',
    }));
    const slice = page => ({ pageSize: 20, total: 51, items: items.slice((page - 1) * 20, page * 20) });
    overview.mockResolvedValue({ ...slice(1), forms: [], voids: [] });
    pendingRecords.mockImplementation(async page => slice(page));
    await approval.retry();
    approval.toggleBatch();
    approval.toggleAll();
    await approval.onReachBottom();
    expect(approval.data.batchSize).toBe(40);
    expect(approval.data.selectedCount).toBe(20);
    expect(approval.data.selected['records-test-20']).toBeUndefined();
    await approval.onReachBottom();
    approval.toggleAll();
    expect(approval.data.selectedCount).toBe(0);
    approval.toggleAll();
    expect(approval.data.selectedCount).toBe(50);
    approval.openCell(event({ id: 'records-test-50' }));
    expect(notify).toHaveBeenCalledWith('一次最多选择 50 条', 'error', '');
    expect(approval.data.selected['records-test-50']).toBeUndefined();
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { total: 0, items: [] } }));
    await approval.switchTab(event({ mode: 'handled' }));
    expect(approval.data.batch).toBe(false);
    expect(approval.data.selectedCount).toBe(0);
    approval.toggleBatch();
    await approval.approveBatch();
    expect(wx.request.mock.calls.map(([req]) => req.method)).toEqual(['GET']);
  });

  it('审批回执数量不匹配，取消勾选并重新加载，不误报成功', async () => {
    const { approval, notify, wx, overview } = await batchPage();
    approval.toggleBatch();
    approval.toggleAll();
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { approvedCount: 1 } }));
    await approval.approveBatch();
    expect(overview).toHaveBeenCalledTimes(2);
    expect(approval.data.selectedCount).toBe(0);
    expect(notify).toHaveBeenCalledWith('未确认审批结果，请核对审批状态', 'error', '');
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
        decidedAt: time, typeLabel: '测试-巡视', targetSummary: '测试-东区｜测试-巡查' }], total: 1,
    } }));
    await approval.switchTab(event({ mode: 'handled' }));
    expect(wx.request.mock.calls[0][0].data).toEqual({ view: 'myField', page: 1, pageSize: 20 });
    expect(approval.data.rows[0].status).toBe('已通过');
    expect(approval.data.rows[0].fields[0]).toEqual({
      label: '摘要', value: '测试-东区｜测试-巡查', display: '测试-东区\n测试-巡查',
    });
    state.access.permissions = ['project.record.view'];
    expect(approval.canLoad()).toBe(false);
    await approval.retry();
    expect(wx.request).toHaveBeenCalledTimes(1);
  });

  it('单条审批记录保留审批人、时间与完整退回原因，撤权后停止读取', async () => {
    const { page, state, session } = mini();
    state.access.permissions.push('project.approval.view');
    const id = '00000000-0000-4000-8000-000000000001';
    const reason = '测试-核对钢筋间距\n测试-补充现场照片';
    session.projectRequest = vi.fn().mockResolvedValue({ total: 1, items: [{
      id: 'test-log', typeLabel: '巡视检查 / 质量巡视', decision: 'returned', decidedByName: '测试-甲', decidedAt: time, reason,
    }] });
    const log = page('log');
    log.onLoad({ id });
    await log.onShow();
    expect(session.projectRequest).toHaveBeenCalledWith('/approvals/logs', 'GET', { recordId: id, page: 1, pageSize: 20 });
    expect(log.data.rows[0]).toMatchObject({ title: '质量巡视', group: '巡视检查', result: '已退回', tone: 'red',
      reviewer: '测试-甲', time: '2026-01-05 07:00', reason });
    const template = readFileSync(path.join(root, 'pages/log/log.wxml'), 'utf8');
    expect(template).not.toContain('ly-kv');
    expect(template).toContain('user-select="{{true}}">{{item.reason}}</text>');
    state.access.permissions = ['project.record.view'];
    expect(log.canLoad()).toBe(false);
    await log.retry();
    expect(session.projectRequest).toHaveBeenCalledTimes(1);
  });

  it('本机暂存和日历共用草稿行，继续编辑和删除照片批次互不干扰', async () => {
    const { page, state, load, wx } = mini();
    state.access.permissions.push('project.record.create');
    wx.navigateTo = vi.fn();
    const camera = load('lib/camera-drafts');
    const photos = [{ id: 'test-set', scene: { category: 'photo' }, photos: [{ capturedAt: time }], savedAt: Date.parse(time) }];
    camera.batches = vi.fn(() => photos);
    camera.discardBatch = vi.fn(id => photos.splice(photos.findIndex(row => row.id === id), 1));
    load('lib/record-editor').localCopies = vi.fn(() => [{
      key: 'test-local', groupCode: 'inspection', typeCode: 'quality', date: '2026-01-05', savedAt: Date.parse(time) - 1000,
    }]);
    const drafts = page('records');
    drafts.onLoad({ view: 'local' });
    await drafts.onShow();
    expect(drafts.data.drafts.map(row => row.key)).toEqual(['batch-test-set', 'test-local']);
    drafts.continueLocal(event({ key: 'test-local' }));
    drafts.continueLocal(event({ key: 'batch-test-set' }));
    expect(wx.navigateTo.mock.calls.map(([arg]) => arg.url)).toEqual(['/pages/edit/edit?local=test-local', '/pages/photo/photo?batch=test-set']);
    let confirm = false;
    drafts.selectComponent = () => ({ confirm: ({ success }) => success({ confirm }) });
    drafts.removeBatch(event({ batch: 'test-set' }));
    expect(camera.discardBatch).not.toHaveBeenCalled();
    confirm = true;
    drafts.removeBatch(event({ batch: 'test-set' }));
    expect(camera.discardBatch).toHaveBeenCalledWith('test-set');
    expect(drafts.data.drafts.map(row => row.key)).toEqual(['test-local']);
    const list = readFileSync(path.join(root, 'pages/records/records.wxml'), 'utf8');
    const calendar = readFileSync(path.join(root, 'pages/calendar/calendar.wxml'), 'utf8');
    expect(list).toContain('is="draftRows" data="{{rows:drafts,canRemove:true}}"');
    expect(calendar).toContain('is="draftRows" data="{{rows:localRows}}"');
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
    expect(list.data.rows[0]).toMatchObject({
      title: '测试-整改', status: '逾期 · 待回复', tone: 'red', party: '测试-单位', schedule: '截止 2026-01-05',
    });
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
    expect(list.data.sections[0].rows[0].brief).toBe('验收不通过');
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

  it.each(['index', 'approval'])('%s 列表仅在手机底部导航出现时遮住下方滚动的文字', name => {
    const view = readFileSync(path.join(root, 'pages', name, name + '.wxml'), 'utf8');
    const style = readFileSync(path.join(root, 'ui/field.wxss'), 'utf8');
    expect(view).toContain("field-page list-page {{dockVisible ? 'has-dock' : ''}}");
    expect(style).toMatch(/@media \(max-width: 599px\)\s*\{\s*\.list-page\.has-dock::after\s*\{[^}]*position: fixed;[^}]*height: calc\(var\(--actions-bottom\) \+ var\(--ly-space-3\)\);/);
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
    expect(list.data.sections[0].rows.map(row => row.statusText)).toEqual(['已生效', '已退回']);
    expect(list.data.allCount).toBe(2);
  });
});

describe('微信每日记录智能语音填表', () => {
  function setup() {
    const app = mini();
    const { wx, state } = app;
    app.session.toast.error = vi.fn();
    state.access.permissions.push('project.record.create');
    state.date = '2026-12-01';
    state.project.name = '测试-语音项目';
    const manager = {
      onStart(fn) { this.ready = fn; },
      onInterruptionBegin(fn) { this.interrupt = fn; },
      onStop(fn) { this.done = fn; },
      onError(fn) { this.error = fn; },
      start: vi.fn(() => manager.ready()),
      stop: vi.fn(() => manager.done({ tempFilePath: 'fake-voice.mp3' })),
    };
    const files = {
      readFile: vi.fn(({ success }) => success({ data: 'ZmFrZS1hdWRpbw==' })),
      unlink: vi.fn(),
    };
    wx.getFileSystemManager = () => files;
    wx.getRecorderManager = () => manager;
    return { ...app, manager, files };
  }

  function record(form) {
    const result = form.startVoice();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1600);
    form.stopVoice();
    now.mockRestore();
    return result;
  }

  const draft = { currentTarget: { dataset: { action: 'draft' } } };
  const edit = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } });

  it('每一种新建表单均从编辑页进入，全部 39 种可录音，麦克风在暂存和提交之间', async () => {
    const { page, load, wx } = setup();
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { items: [], total: 0 } }));
    const template = readFileSync(path.join(root, 'pages/edit/edit.wxml'), 'utf8');
    expect(template).toContain('wx:if="{{voiceAllowed && !pending && !comparing && !conflict}}"');
    expect(template).toContain('aria-label="智能语音填表"');
    expect(template).not.toMatch(/查看润色稿|重新整理|按住语音填表|撤销填入|文字描述|整理并填表|现场描述/);
    expect(template).toContain('catchtouchstart="startVoice"');
    expect(template).toContain('catchtouchmove="moveVoice"');
    expect(template).toContain('catchtouchend="stopVoice"');
    expect(template).toContain('catchtouchcancel="cancelVoice"');
    const microphone = template.indexOf('catchtouchstart="startVoice"');
    expect(template.indexOf('data-action="draft"')).toBeGreaterThan(template.indexOf('class="ly-foot"'));
    expect(microphone).toBeGreaterThan(template.indexOf('data-action="draft"'));
    expect(microphone).toBeLessThan(template.indexOf('data-action="submit"'));
    const opened = [];
    for (const group of load('lib/catalog').DAILY_RECORD_GROUPS) {
      for (const type of group.subTypes) {
        const form = page('edit');
        await form.onLoad({ group: group.code, kind: type.code });
        expect(form.data.error).toBe('');
        expect(form.data.voiceAllowed).toBe(true);
        expect(form.data.kind).toBe(type.label);
        const recording = form.startVoice();
        expect(form.data.voicePhase).toBe('recording');
        form.onHide();
        await recording;
        expect(form.data.voicePhase).toBe('');
        form.onUnload();
        opened.push(group.code + '.' + type.code);
      }
    }
    expect(new Set(opened).size).toBe(39);
    expect(wx.request.mock.calls.some(([req]) => req.method === 'POST')).toBe(false);
  });

  const finger = { identifier: 7, clientX: 50, clientY: 60 };
  const release = { changedTouches: [finger], touches: [] };

  it('录音切换声波时保留触摸目标，外层收到松手即可停止并回填一次', async () => {
    const { page, wx, manager, files } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    const template = readFileSync(path.join(root, 'pages/edit/edit.wxml'), 'utf8');
    const editor = template.match(/<view class="ly-page field-page editor [^>]*>/u)[0];
    expect(editor).toContain('capture-bind:touchend="stopVoice"');
    expect(editor).toContain('capture-bind:touchcancel="cancelVoice"');
    const button = template.split('catchtouchcancel="cancelVoice">')[1].split('</button>')[0];
    expect(button).not.toMatch(/wx:(?:if|elif|else)/u);
    const styles = readFileSync(path.join(root, 'pages/edit/edit.wxss'), 'utf8');
    expect(styles).toMatch(/\.voice-mic view\s*\{\s*pointer-events: none;/u);
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      polishedText: '测试-模板松动。', content: { issues: '测试-模板松动。' },
    } }));
    const result = form.startVoice({ touches: [finger] });
    form.voiceRun.started -= 1600;
    manager.stop.mockImplementationOnce(() => undefined);
    form.stopVoice(release);
    expect(manager.stop).toHaveBeenCalledTimes(1);
    expect(form.data.voicePhase).toBe('processing');
    form.stopVoice(release);
    form.cancelVoice(release);
    manager.done({ tempFilePath: 'fake-voice.mp3' });
    await result;
    expect(manager.stop).toHaveBeenCalledTimes(1);
    expect(files.unlink).toHaveBeenCalledExactlyOnceWith({ filePath: 'fake-voice.mp3' });
    expect(wx.request).toHaveBeenCalledTimes(1);
    expect(form.row.values.issues).toBe('测试-模板松动。');
    expect(form.data.voicePhase).toBe('');
  });

  it('另一根手指松开不结束录音，原手指松开后迟到的开始事件不能恢复录音状态', async () => {
    const { page, manager, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    manager.stop.mockImplementationOnce(() => undefined);
    const result = form.startVoice({ touches: [finger] });
    form.voiceRun.started -= 1600;
    form.stopVoice({ changedTouches: [{ identifier: 8 }], touches: [finger] });
    expect(manager.stop).not.toHaveBeenCalled();
    expect(form.data.voicePhase).toBe('recording');
    form.stopVoice(release);
    manager.ready();
    expect(form.data.voicePhase).toBe('processing');
    expect(manager.stop).toHaveBeenCalledTimes(1);
    manager.error();
    await result;
    expect(form.data.voicePhase).toBe('');
    expect(wx.request).not.toHaveBeenCalled();
  });

  it.each(['触摸取消', '系统中断', '再次按下'])('%s时停止未结束的录音，丢弃音频并可再次填写', async action => {
    const { page, manager, wx, files } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    const result = form.startVoice({ touches: [finger] });
    form.voiceRun.started -= 1600;
    if (action === '触摸取消') form.cancelVoice(release);
    else if (action === '系统中断') manager.interrupt();
    else form.startVoice({ touches: [finger] });
    expect(manager.stop).toHaveBeenCalledTimes(1);
    await result;
    expect(files.readFile).not.toHaveBeenCalled();
    expect(files.unlink).toHaveBeenCalledTimes(1);
    expect(wx.request).not.toHaveBeenCalled();
    expect(form.data.voicePhase).toBe('');
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      polishedText: '测试-整改。', content: { rectification: '测试-整改。' },
    } }));
    await record(form);
    expect(manager.stop).toHaveBeenCalledTimes(2);
    expect(form.row.values.rectification).toBe('测试-整改。');
  });

  it('语音修改记录日期后显示、再次录音和暂存一致，保存前不改变列表日期', async () => {
    const { page, wx, state } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'construction', kind: 'environment' });
    form.update(edit('weatherOk', 'true'));
    const speak = async date => {
      wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
        polishedText: '测试-填写日期。', content: {}, timeEdits: { recordDate: date },
      } }));
      await record(form);
    };
    await speak('2026-12-02');
    expect(form.data.date).toBe('2026-12-02');
    expect(form.row.values.recordDate).toBe('2026-12-02');
    expect(form.data.dirty).toBe(true);
    expect(form.data.voicePhase).toBe('');
    expect(state.date).toBe('2026-12-01');
    await speak('2026-12-03');
    expect(wx.request.mock.calls[1][0].data.recordDate).toBe('2026-12-02');
    expect(form.row.date).toBe('2026-12-03');
    wx.getNetworkType = ({ success }) => success({ networkType: 'wifi' });
    wx.switchTab = vi.fn();
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 201, data: {
      id: 'test-voice-date', recordDate: '2026-12-03', status: 'draft',
    } }));
    await form.save(draft);
    const saved = wx.request.mock.calls[2][0].data;
    expect(saved.recordDate).toBe('2026-12-03');
    expect(saved.content).toEqual({ weatherOk: true });
    expect(state.date).toBe('2026-12-03');
    expect(state.savedRecord).toBe('test-voice-date');
  });

  it('语音改日期只联动自动生成的通知单日期，不能覆盖人工指定的日期', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    form.setData({ units: [] });
    form.toggleNotice({ detail: { value: true } });
    for (const [date, expected] of [['2026-12-02', '2026-12-02'], ['2026-12-03', '2026-12-09']]) {
      wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
        polishedText: '测试-填写日期。', content: {}, timeEdits: { recordDate: date },
      } }));
      await record(form);
      expect(form.row.date).toBe(date);
      expect(form.row.notice.processingTime).toBe(expected);
      form.noticeInput(edit('processingTime', '2026-12-09'));
    }
  });

  it('旁站时间支持分次修改，保留手改日期，拒绝倒序时段', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'side_station', kind: 'quality' });
    const speak = async (content, timeEdits) => {
      wx.request.mockImplementationOnce(req => req.success({ statusCode: 200,
        data: { polishedText: '测试-时间。', content, timeEdits } }));
      await record(form);
    };
    await speak({ startAt: '2026-12-02T08:00', endAt: '2026-12-02T11:30' });
    expect(form.controls.startAt.date).toBe('2026-12-02');
    expect(form.controls.endAt.time).toBe('11:30');
    await speak({ startAt: '2026-12-01T09:00' }, { clockOnly: ['startAt'] });
    expect(form.row.values.startAt).toBe('2026-12-02T09:00');
    await speak({ endAt: '2026-12-02T08:30' });
    expect(form.row.values.endAt).toBe('2026-12-02T11:30');
    form.update(edit('startAt', '2026-12-02T08:15'));
    await speak({}, { clear: ['startAt', 'endAt'] });
    expect(form.row.values.startAt).toBe('2026-12-02T08:15');
    expect(form.row.values.endAt).toBe('');
    expect(form.row.date).toBe('2026-12-01');
  });

  it('按行设置人员证书到期日期，保留姓名，不创建不存在的行', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'review', kind: 'personnel_qualification' });
    wx.nextTick = fn => fn();
    form.addRow({ currentTarget: { dataset: { id: 'personnel' } } });
    form.update(edit('personnel-0-name', '测试甲'));
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      polishedText: '测试-有效期。', content: {}, timeEdits: { personnelDates: { 1: '2028-02-29', 2: '2027-01-02' } },
    } }));
    await record(form);
    expect(form.row.tables.personnel).toEqual([{ name: '测试甲', validUntil: '2028-02-29' }]);
  });

  it('短按、滑离和等待授权时松手不上传，已取消的迟到录音不会影响下一次', async () => {
    const { page, wx, manager, files } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    const start = { touches: [{ clientX: 50, clientY: 60 }] };
    const short = form.startVoice(start);
    form.stopVoice();
    await short;
    expect(form.data.voicePhase).toBe('');
    const moved = form.startVoice(start);
    form.moveVoice({ touches: [{ clientX: 50, clientY: 5 }] });
    await moved;
    expect(form.data.voicePhase).toBe('');
    manager.start.mockImplementationOnce(() => undefined);
    const late = form.startVoice(start);
    expect(form.data.voicePhase).toBe('opening');
    form.stopVoice();
    manager.ready();
    await late;
    expect(manager.stop).toHaveBeenCalledTimes(3);
    expect(files.readFile).not.toHaveBeenCalled();
    expect(files.unlink).toHaveBeenCalledTimes(3);
    expect(wx.request).not.toHaveBeenCalled();
    expect(form.data.dirty).toBe(false);
    expect(form.data.voicePhase).toBe('');
  });

  it('从录音到回填，保留手工字段，人工暂存只发送确认后的内容', async () => {
    const { page, state, load, wx, manager, files } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    form.update(edit('workName', '测试-手填工作'));
    const content = {
      inspectionPart: '测试-二层', workName: '测试-模型工作', inspectionContent: '测试-检查模板',
      issues: '测试-模板松动', rectification: '测试-及时加固',
    };
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { polishedText: '测试-二层模板松动，需及时加固。', content } }));
    const recording = form.startVoice();
    await form.startVoice();
    await form.save(draft);
    expect(manager.start).toHaveBeenCalledExactlyOnceWith({
      duration: 90000, sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000, format: 'mp3',
    });
    expect(wx.request).not.toHaveBeenCalled();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1600);
    form.stopVoice();
    now.mockRestore();
    await recording;
    expect(files.readFile.mock.calls[0][0].encoding).toBe('base64');
    expect(files.unlink).toHaveBeenCalledExactlyOnceWith({ filePath: 'fake-voice.mp3' });
    expect(wx.request).toHaveBeenCalledTimes(1);
    const request = wx.request.mock.calls[0][0];
    expect(new URL(request.url).pathname).toBe('/projects/test-a/daily-records/voice-fill');
    expect(request.method).toBe('POST');
    expect(request.data).toEqual({ groupCode: 'inspection', subType: 'quality', recordDate: state.date, audio: 'ZmFrZS1hdWRpbw==' });
    expect(form.data.voiceText).toBeUndefined();
    expect(form.data.voicePhase).toBe('');
    expect(form.controls.inspectionPart.value).toBe(content.inspectionPart);
    expect(form.controls.inspectionContent.value).toBe(content.inspectionContent);
    expect(form.controls.rectification.value).toBe(content.rectification);
    expect(form.data.missing).toBe(0);
    expect(form.data.dirty).toBe(true);
    expect(form.controls.issues.value).toBe(content.issues);
    expect(form.controls.workName.value).toBe('测试-手填工作');
    expect(load('lib/record-editor').localCopies()).toEqual([]);
    form.update(edit('issues', '测试-核对后的结论'));
    wx.getNetworkType = ({ success }) => success({ networkType: 'wifi' });
    wx.switchTab = vi.fn();
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 201, data: {
      id: 'test-draft-id', recordDate: state.date, status: 'draft',
    } }));
    await form.save(draft);
    const saved = wx.request.mock.calls[1][0].data;
    expect(saved.action).toBe('draft');
    expect(saved.content).toEqual({ ...content, workName: '测试-手填工作', issues: '测试-核对后的结论' });
    expect(saved).not.toHaveProperty('audio');
    expect(saved).not.toHaveProperty('voiceText');
    expect(state.savedRecord).toBe('test-draft-id');
    expect(load('lib/record-editor').localCopies()).toEqual([]);
  });

  it('录音整理中断时不显示原话，再次录音只发送新音频', async () => {
    const { page, wx, manager, session } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'inspection', kind: 'quality' });
    const text = '测试-楼板模板有一处松动';
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { retryText: text, content: {} } }));
    await record(form);
    expect(session.toast.error).toHaveBeenCalledExactlyOnceWith('未能整理这段描述，请重新录音', { source: form });
    expect(form.data.voiceText).toBeUndefined();
    expect(form.voiceRetryText).toBeUndefined();
    expect(form.data.voicePhase).toBe('');
    expect(form.data.dirty).toBe(false);
    const polishedText = '测试-楼板模板有一处松动。';
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { polishedText, content: { issues: polishedText } } }));
    await record(form);
    expect(wx.request.mock.calls[1][0].data.audio).toBe('ZmFrZS1hdWRpbw==');
    expect(wx.request.mock.calls[1][0].data).not.toHaveProperty('text');
    expect(manager.start).toHaveBeenCalledTimes(2);
    expect(form.row.values.issues).toBe(polishedText);
  });

  it('语音分次勾选危大巡视，手工修正后不能被录音覆盖', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: { items: [] } }));
    await form.onLoad({ group: 'inspection', kind: 'hazard' });
    const speak = async (index, value) => {
      const inspectionItems = Array.from({ length: 16 }, (_, i) => i === index ? value : null);
      wx.request.mockImplementationOnce(req => req.success({ statusCode: 200,
        data: { polishedText: '测试-巡视。', content: { inspectionItems } } }));
      await record(form);
    };
    await speak(2, '未在岗');
    await speak(3, '已交底');
    await speak(2, '在岗履职');
    expect(form.controls['inspectionItems-2-answer'].value).toBe('在岗履职');
    form.update(edit('inspectionItems-2-answer', '履职较差'));
    await speak(2, '未在岗');
    expect(JSON.parse(form.row.values.inspectionItems)).toEqual([null, null, '履职较差', '已交底', ...Array(12).fill(null)]);
  });

  it('指定审查行时只选择已有行，不改手填审查项', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'review', kind: 'company_qualification' });
    wx.nextTick = fn => fn();
    wx.pageScrollTo = vi.fn();
    form.addRow({ currentTarget: { dataset: { id: 'items' } } });
    form.update(edit('items-0-itemName', '测试-资质'));
    form.update(edit('items-0-remark', '测试-保留备注'));
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200,
      data: { polishedText: '第一行符合。', content: {}, rowChoices: { 1: 'conform', 3: 'nonconform' } } }));
    await record(form);
    expect(form.controls['items-0-result'].value).toBe('conform');
    expect(form.row.tables.items).toEqual([{ itemName: '测试-资质', result: 'conform', remark: '测试-保留备注' }]);
  });

  it('录音后直接填写润色后的影响原因，缺少润色稿时不回填', async () => {
    const { page, wx, session } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'construction', kind: 'environment' });
    const raw = '因降雨原因导致施工暂停';
    const polishedText = '受降雨影响，现场施工暂停。';
    const content = { weatherOk: false, impactReason: polishedText };
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { text: raw, content } }));
    await record(form);
    expect(session.toast.error).toHaveBeenCalledExactlyOnceWith('未能整理这段描述，请重新录音', { source: form });
    expect(form.data.voiceText).toBeUndefined();
    expect(form.row.values.impactReason).toBe('');
    expect(form.data.dirty).toBe(false);
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: { polishedText, content } }));
    await record(form);
    expect(form.row.values.weatherOk).toBe('false');
    expect(form.row.values.impactReason).toBe(polishedText);
    expect(form.data.voiceText).toBeUndefined();
    expect(form.data.voicePhase).toBe('');
  });

  it.each(['更改日期', '退出表单'])('%s后丢弃之前的录音结果，也不保存转写', async action => {
    const { page, wx, load } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'construction', kind: 'environment' });
    const task = record(form);
    await vi.waitFor(() => expect(wx.request).toHaveBeenCalledTimes(1));
    expect(form.data.voicePhase).toBe('processing');
    if (action === '退出表单') form.onUnload();
    else form.changeDate({ detail: { value: '2026-01-21' } });
    wx.request.mock.calls[0][0].success({ statusCode: 200, data: {
      polishedText: '测试-雨天停工。', content: { weatherOk: false, impactReason: '测试-雨天停工。' },
    } });
    await task;
    expect(form.row.values.impactReason).toBe('');
    expect(form.voiceLast).toBeUndefined();
    expect(form.data.voicePhase).toBe('');
    expect(load('lib/record-editor').localCopies()).toEqual([]);
  });

  it('拒绝录音和服务失败后恢复按钮，允许重录和手填', async () => {
    const { page, manager, wx, session } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'construction', kind: 'progress' });
    const recording = form.startVoice();
    manager.error();
    await recording;
    expect(session.toast.error).toHaveBeenCalledExactlyOnceWith('无法使用麦克风，请检查录音权限', { source: form });
    expect(form.data.voicePhase).toBe('');
    expect(wx.request).not.toHaveBeenCalled();
    wx.request.mockImplementationOnce(req => req.fail({ errMsg: 'request timeout' }));
    await record(form);
    expect(session.toast.error).toHaveBeenCalledTimes(2);
    expect(form.data.dirty).toBe(false);
    expect(form.data.voicePhase).toBe('');
    form.update(edit('constructionPart', '测试-手动修正'));
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      polishedText: '测试-二层木工两人。', content: { constructionPart: '测试-二层', labor: [{ type: '测试-木工', count: 2 }] },
    } }));
    await record(form);
    expect(wx.request.mock.calls[1][0].data.audio).toBe('ZmFrZS1hdWRpbw==');
    expect(form.row.tables.labor).toEqual([{ type: '测试-木工', count: '2' }]);
    expect(form.row.values.constructionPart).toBe('测试-手动修正');
  });

  it('再次录音时更新未手改的表格，保留手工修正', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'construction', kind: 'progress' });
    async function fill(count) {
      wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
        polishedText: '测试-三层木工' + count + '人。', content: { constructionPart: '测试-三层', labor: [{ type: '测试-木工', count }] },
      } }));
      await record(form);
    }
    await fill(2);
    form.update(edit('constructionPart', '测试-手改部位'));
    await fill(3);
    expect(form.row.tables.labor).toEqual([{ type: '测试-木工', count: '3' }]);
    expect(form.row.values.constructionPart).toBe('测试-手改部位');
    expect(form.data.voicePhase).toBe('');
  });

  it('用户清空自动填写的部位和表格后，再次录音不重新添加已删除内容', async () => {
    const { page, wx } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'construction', kind: 'progress' });
    wx.request.mockImplementation(req => req.success({ statusCode: 200, data: {
      polishedText: '测试-三层木工两人。', content: { constructionPart: '测试-三层', labor: [{ type: '测试-木工', count: 2 }] },
    } }));
    await record(form);
    expect(form.row.values.constructionPart).toBe('测试-三层');
    expect(form.row.tables.labor).toEqual([{ type: '测试-木工', count: '2' }]);
    form.update(edit('constructionPart', ''));
    form.selectComponent = () => ({ confirm: ({ success }) => success({ confirm: true }) });
    form.removeRow({ currentTarget: { dataset: { id: 'labor', index: 0 } } });
    await record(form);
    expect(form.row.values.constructionPart).toBe('');
    expect(form.row.tables.labor).toEqual([]);
  });

  it('无新建权限或项目已结束不能使用麦克风，只有修改权限可在本人草稿生成建议', async () => {
    const { page, state, wx, manager } = setup();
    state.access.permissions = ['project.record.view', 'project.record.update_own'];
    const denied = page('edit');
    await denied.onLoad({ group: 'construction', kind: 'environment' });
    await denied.startVoice();
    expect(denied.data.voiceAllowed).toBeUndefined();
    expect(manager.start).not.toHaveBeenCalled();
    const id = '00000000-0000-4000-8000-000000000001';
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      id, groupCode: 'construction', subType: 'environment', status: 'draft', createdByMe: true,
      content: { weatherOk: false }, recordDate: state.date, files: [], images: [],
    } }));
    const form = page('edit');
    await form.onLoad({ id });
    expect(form.data.voiceAllowed).toBe(true);
    wx.request.mockImplementationOnce(req => req.success({ statusCode: 200, data: {
      polishedText: '测试-降雨停工。', content: { impactReason: '测试-降雨停工', weatherOk: true },
    } }));
    await record(form);
    expect(wx.request.mock.calls[1][0].data.recordId).toBe(id);
    expect(form.row.values.weatherOk).toBe('false');
    expect(form.row.values.impactReason).toBe('测试-降雨停工');
    state.project.status = 'closed';
    await form.startVoice();
    expect(manager.start).toHaveBeenCalledTimes(1);
    expect(wx.request).toHaveBeenCalledTimes(2);
  });

  it.each(['取消', '切换项目', '离开页面'])('%s后迟到的建议不写回表单或本机草稿', async action => {
    const { page, wx, state, load } = setup();
    const form = page('edit');
    await form.onLoad({ group: 'other', kind: 'other' });
    const result = record(form);
    await vi.waitFor(() => expect(wx.request).toHaveBeenCalledTimes(1));
    if (action === '取消') form.cancelVoice();
    else if (action === '切换项目') state.project = { ...state.project, projectId: 'test-b' };
    else form.onUnload();
    wx.request.mock.calls[0][0].success({ statusCode: 200, data: { polishedText: '测试', content: { content: '测试-迟到' } } });
    await result;
    expect(form.row.values.content).toBe('');
    expect(form.data.dirty).toBeFalsy();
    expect(load('lib/record-editor').localCopies()).toEqual([]);
  });
});
