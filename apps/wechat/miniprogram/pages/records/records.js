const { context, guard, home, state } = require('../../lib/session')
const { listActions } = require('../../lib/records')
const { initialFilters, recordList } = require('./list')
const { draftsForProject, continueLocal, removeBatch } = require('../../lib/field-drafts')

Page({
  ...listActions,
  ...recordList,
  continueLocal,
  removeBatch,
  data: { ...initialFilters, sections: [], loading: true },
  onLoad({ view, day, from } = {}) {
    this.project = state.project
    const titles = {
      mine: '我的记录', mineDraft: '项目草稿', minePending: '待审批', mineReturned: '退回修改',
      acceptance: '质量验收明细', reported: '今日填报', week: '本周填报', recent: '近 30 天填报', local: '本机暂存',
    }
    if (!Object.keys(titles).includes(view)) return
    const date = /^\d{4}-\d{2}-\d{2}$/
    if (['reported', 'week', 'recent', 'acceptance'].includes(view)) {
      if (!date.test(day) || (view !== 'reported' && (!date.test(from) || from > day))) return home()
      this.day = day
      this.from = view === 'reported' ? day : from
    }
    this.scope = view
    this.setData({ local: view === 'local', acceptance: view === 'acceptance', scoped: view !== 'mine' })
    wx.setNavigationBarTitle({ title: titles[view] })
  },
  onShow() {
    if (!guard()) return
    if (this.project !== state.project) return home()
    if (this.data.local) {
      const ctx = context()
      if (!ctx.canCreate && !ctx.canUpdate) return home()
      return this.setData({ ...ctx, drafts: draftsForProject(), loading: false })
    }
    this.setData({ drafts: draftsForProject().filter(row => row.recordId).map(row => ({ recordId: row.recordId })) })
    if (!this.listKey) {
      this.setData(context())
      this.restoreList(this.scope ? 'records:' + this.scope + (this.day || '') + (this.from || '') : 'records')
    }
    return this.refresh()
  },
  async onPullDownRefresh() {
    if (!this.data.local) return listActions.onPullDownRefresh.call(this)
    this.onShow()
    wx.stopPullDownRefresh()
  },
})
