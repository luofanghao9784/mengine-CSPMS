const { context, guard } = require('../../lib/session')
const { listActions } = require('../../lib/records')
const { initialFilters, recordList } = require('./list')

Page({
  ...listActions,
  ...recordList,
  data: { ...initialFilters, sections: [], loading: true },
  onLoad({ view, day } = {}) {
    const titles = { mineDraft: '我的草稿', mineReturned: '待我修改', reported: '今日填报' }
    if (!Object.keys(titles).includes(view)) return
    if (view === 'reported' && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return
    this.scope = view
    this.day = view === 'reported' ? day : ''
    this.setData({ scoped: true })
    wx.setNavigationBarTitle({ title: titles[view] })
  },
  onShow() {
    if (!guard()) return
    if (!this.listKey) {
      this.setData(context())
      this.restoreList(this.scope ? 'records:' + this.scope + this.day : 'records')
    }
    return this.refresh()
  },
})
