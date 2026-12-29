const { state, guard, context, home, open } = require('../../lib/session')
const { pullDown, readView, remember } = require('../../lib/page-cache')
const { loadProjectHome } = require('../../lib/project-home')

Page({
  data: { loading: true, expanded: false },
  onLoad() {
    this.project = state.project
  },
  onShow() {
    if (!guard()) return
    const ctx = context()
    if (!ctx.canViewHome || this.project !== state.project) return home()
    this.setData({ project: ctx.project, canViewEvents: ctx.canViewEvents })
    // 复用首页校验过账号、项目和权限的最新结果，不重复请求。
    const cached = readView('dashboard')
    if (!cached) return this.retry()
    this.setData({ ...cached.data, loading: false, error: '' })
  },
  onUnload() {
    this.project = null
  },
  onPullDownRefresh: pullDown,
  async retry() {
    if (this.loading || !guard()) return
    if (!context().canViewHome || this.project !== state.project) return home()
    this.loading = true
    try {
      const { summary, records } = await loadProjectHome()
      if (!this.project || this.project !== state.project) return
      const cached = readView('dashboard')
      remember('dashboard', { summary, records }, cached && cached.top)
      this.setData({ summary, records, loading: false, error: '' })
    } catch (error) {
      if (!this.project || this.project !== state.project || error.status === 401) return
      if (error.status === 403) {
        state.views.delete('dashboard')
        this.setData({ summary: null, records: null })
        return home()
      }
      this.setData({ loading: false, error: error.message })
    } finally {
      this.loading = false
    }
  },
  toggleHazards() {
    this.setData({ expanded: !this.data.expanded })
  },
  go(e) {
    if (!guard()) return
    const ctx = context()
    if (!ctx.canViewHome || this.project !== state.project) return home()
    const { page, stage } = e.currentTarget.dataset
    if (page === 'acceptance' && this.data.records && this.data.records.acceptance.total) {
      const { date, recentFrom } = this.data.records
      return open('records', { view: 'acceptance', day: date, from: recentFrom })
    }
    if (page === 'calendar') open(page)
    if (page === 'rectifications' && ctx.canViewEvents) open(page, { stage })
  },
})
