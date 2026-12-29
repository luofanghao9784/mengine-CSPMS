const { showDock } = require('../../lib/nav-dock')
const { icons, context, bootstrap, state, open, loginPage, home } = require('../../lib/session')
const { approvalOverview } = require('../../lib/approvals')
const { taskCount } = require('../../lib/rectifications')
const { draftsForProject } = require('../../lib/field-drafts')
const { DAILY_RECORD_GROUPS, formatDate } = require('../../lib/catalog')
const { listActions, loadingCounts } = require('../../lib/records')
const { initialFilters, listCell, recordList } = require('../records/list')

Page({
  ...listActions,
  ...recordList,
  data: {
    ...initialFilters, daily: true, counts: loadingCounts, sections: [], loading: true,
    createGroups: DAILY_RECORD_GROUPS.map(group => ({
      code: group.code, label: group.label, icon: icons[group.code], count: group.subTypes.length,
    })),
  },
  async onShow() {
    if (this.data.ready && state.session) showDock(this)
    if (this.starting) return
    this.starting = true
    if (!this.data.ready) this.setData({ startupError: '', loading: true })
    try {
      if (!(await bootstrap())) return
      if (this.unloaded) return
      // 项目或权限变化时销毁微信保留的旧标签页，避免切回时短暂显示原数据。
      if (this.project && this.project !== state.project) return home()
      // 补填历史记录后仍按保存的 ID 打开详情，今日列表和新建日期始终回到今天。
      state.date = formatDate(new Date())
      const ctx = context()
      const sameProject = this.project === state.project
      const sameDay = sameProject && this.listKey === 'day:' + state.date && this.data.date === state.date
      const keepList = ctx.canView && (sameDay || this.restoreList('day:' + state.date))
      this.setData({
        ...ctx,
        rectificationCount: sameProject ? this.data.rectificationCount : '', drafts: this.drafts(), ready: true,
        ...(!keepList ? { ...initialFilters, daily: true, sections: [], counts: loadingCounts, total: null, more: false, loading: true } : {}),
      })
      showDock(this)
      this.project = state.project
      if (!ctx.canView && ctx.canViewHome && (ctx.canManageEvents || ctx.canReply)) this.refreshRectifications()
      if (ctx.canView && state.savedRecord) {
        const id = state.savedRecord
        state.savedRecord = null
        open('record', { id })
      }
      if (ctx.canView) {
        if (ctx.canReview) this.refreshApprovals()
        return this.refresh()
      } else this.setData({ loading: false, sections: [] })
    } catch (error) {
      if (this.unloaded || error.status === 401) return
      if (this.data.ready && this.project && this.project === state.project && this.data.date === state.date &&
          (error.offline || error.status >= 500)) {
        this.setData({ drafts: this.drafts(), loading: false, error: error.message })
      } else if (error.offline && state.session && context().canView) {
        this.listQuery = null
        this.setData({ ...context(), ready: true, drafts: this.drafts(), loading: false,
          error: error.message, sections: [], counts: [], more: false, total: null })
        showDock(this)
      } else {
        showDock(this)
        this.setData({ ready: false, startupError: error.message, loading: false })
      }
    } finally {
      this.starting = false
    }
  },
  onUnload() {
    this.unloaded = true
    listActions.onUnload.call(this)
  },
  async refreshRectifications() {
    const project = state.project
    try {
      const rectificationCount = await taskCount()
      if (project === state.project && !this.unloaded) this.setData({ rectificationCount })
    } catch (error) {
      if (project === state.project && !this.unloaded) this.setData({ rectificationCount: error.message })
    }
  },
  async refreshApprovals() {
    const project = state.project
    try {
      await approvalOverview()
      if (project === state.project && !this.unloaded) showDock(this)
    } catch (error) {
      if (project !== state.project || this.unloaded || error.status === 401) return
      if (!state.approvals || !state.approvals.first) showDock(this)
    }
  },
  async onPullDownRefresh() {
    try {
      await this.onShow()
    } finally {
      wx.stopPullDownRefresh()
    }
  },
  drafts: draftsForProject,
  choose(e) {
    if (this.project !== state.project || !context().canCreate) return
    const group = this.data.createGroups.find(item => item.code === e.currentTarget.dataset.code)
    if (group) open('types', { group: group.code })
  },
  switchRange(e) {
    const daily = e.currentTarget.dataset.range === 'today'
    if (daily === this.data.daily) return
    this.setData({ daily })
    return this.refresh()
  },
  filters() {
    return { ...recordList.filters.call(this), daily: this.data.daily }
  },
  queryParams() {
    const params = recordList.queryParams.call(this)
    if (!this.data.daily) return params
    return { ...params, from: state.date, to: state.date }
  },
  buildSections(rows) {
    if (!this.data.daily) return recordList.buildSections.call(this, rows)
    const localIds = new Set((this.data.drafts || []).map(item => item.recordId).filter(Boolean))
    const mine = []
    const rest = []
    for (const row of rows) {
      const pending = this.data.canUpdate && row.createdByMe && ['draft', 'returned'].includes(row.status)
      const group = pending && !this.data.filter ? mine : rest
      group.push(listCell(row, localIds))
    }
    return [
      { title: '待我完善', rows: mine },
      { title: this.data.filter || (mine.length ? '其他记录' : '今日记录'), rows: rest },
    ].filter((section) => section.rows.length)
  },
  go(e) {
    const { page, mode } = e.currentTarget.dataset
    const ctx = context()
    if (page === 'account') {
      if (!ctx.canView && !mode) open('account')
      return
    }
    if (!this.project || this.project !== state.project) return
    if (page === 'rectifications' && !ctx.contractor && !ctx.canViewEvents) return
    if ((page === 'photo' || page === 'groups') && !ctx.canCreate) return
    if (page === 'calendar' && !ctx.canView) return
    if (page === 'photo') return open('photo', { entry: 'record' })
    if (page === 'records') return open('records', { view: 'local' })
    if (['rectifications', 'groups', 'calendar'].includes(page)) open(page)
  },
  signIn() {
    loginPage()
  },
})
