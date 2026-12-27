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
      module, exports: module.exports, wx, setTimeout, clearTimeout, setInterval, clearInterval, getCurrentPages: () => pages,
      require: child => load(child, path.dirname(file)),
      Page: definition => { module.exports = definition; },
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
