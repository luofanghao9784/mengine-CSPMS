const { state } = require('./session')

// 只在当前会话和项目内暂存展示数据。操作权限、表单草稿和拍照批次不从这里恢复。
const lifetime = 5 * 60 * 1000
const limit = 20

function readView(key) {
  const view = state.views.get(key)
  if (!view || !state.me || !state.access) return
  if (view.project !== state.project || view.session !== state.session ||
      view.user !== state.me.user.id || view.role !== state.access.role ||
      view.permissions !== JSON.stringify(state.access.permissions) || Date.now() - view.updated >= lifetime) {
    state.views.delete(key)
    return
  }
  return view
}

function remember(key, data, top = 0, page = 1) {
  if (!key || !state.me || !state.project || !state.session || !state.access) return
  const view = {
    project: state.project, session: state.session, user: state.me.user.id,
    key, role: state.access.role, permissions: JSON.stringify(state.access.permissions),
    updated: Date.now(), data, top, page,
  }
  state.views.delete(key)
  if (state.views.size >= limit) state.views.delete(state.views.keys().next().value)
  state.views.set(key, view)
  return view
}

// 微信会保留原页面的滚动位置。只有重建页面时才需要主动恢复，刷新完成时不再滚动。
function restore(page, key) {
  const view = readView(key)
  page.view = view
  page.scrolled = false
  if (!view) return false
  page.page = view.page
  page.setData({ ...view.data, loading: false, error: '', failed: false }, () => {
    if (!view.top || !page.view || page.view.key !== key || page.scrolled || page.project === null) return
    const pages = getCurrentPages()
    if (pages[pages.length - 1] === page) {
      wx.pageScrollTo({ scrollTop: view.top, duration: 0 })
    }
  })
  return true
}

function trackScroll({ scrollTop }) {
  this.scrolled = true
  if (this.view) this.view.top = Math.max(0, scrollTop)
}

function display(page, key, data) {
  const top = page.view && page.view.key === key ? page.view.top : 0
  page.view = remember(key, data, top, page.page)
  const patch = {}
  for (const field of Object.keys(data)) {
    if (JSON.stringify(page.data[field]) !== JSON.stringify(data[field])) patch[field] = data[field]
  }
  if (page.data.loading) patch.loading = false
  if (page.data.error) patch.error = ''
  if (page.data.failed) patch.failed = false
  if (Object.keys(patch).length) page.setData(patch)
}

async function pullDown() {
  try {
    await this.retry()
  } finally {
    wx.stopPullDownRefresh()
  }
}

// 短暂断网时保留已读内容，只允许查看。权限、范围或单据状态错误不能沿用旧详情。
function detailError(page, error) {
  if (error.status === 401) return
  if (page.data.title && (error.offline || error.status >= 500)) {
    page.setData({ stale: error.message, loading: false })
    return
  }
  state.views.delete(page.viewKey)
  page.view = null
  page.setData({ error: error.message, title: '', action: '', stale: '', loading: false })
}

function recordChanged(id) {
  state.approvals = null
  state.views.delete('approval')
  state.views.delete('record:' + id)
  state.views.delete('log:' + id)
  for (const key of state.views.keys()) {
    if (key.startsWith('month:')) state.views.delete(key)
  }
}

module.exports = { recordChanged, detailError, readView, remember, restore, trackScroll, display, pullDown }
