const { pagedList } = require('../../lib/records')
const { readView, remember, restore } = require('../../lib/page-cache')
const { context, state, open } = require('../../lib/session')
const { stages, checkAccess, listNotices, noticeCell } = require('../../lib/rectifications')
const { timeText } = require('../../lib/site-photos')

function noticeRow(item) {
  const { id, title, value, tone } = noticeCell(item)
  const source = item.source || item
  const fields = []
  if (item.contractor) fields.push({ label: '责任单位', value: item.contractor })
  else if (source.recipient) fields.push({ label: '发文对象', value: source.recipient })
  else if (item.assignedBy) fields.push({ label: '下发人', value: item.assignedBy })

  if (item.assignedAt) {
    fields.push({ label: '整改期限', value: timeText(item.dueAt).slice(0, 10), overdue: item.overdue })
  } else if (source.processingTime) {
    fields.push({ label: '处理时间', value: source.processingTime })
  }
  return { id, title, status: value, tone: tone || 'amber', fields }
}

Page({
  ...pagedList,
  data: { filter: 'notices', tabIndex: 0, rows: [], loading: true },
  onLoad({ stage } = {}) {
    this.project = state.project
    const ctx = context()
    const tabs = Object.keys(stages)
      .filter((code) => !ctx.contractor || code !== 'dispatch')
      .map((code) => ({ code, label: stages[code] }))
    if (tabs.length >= 5) tabs[0].label = '全部状态'
    if (!checkAccess(this.project)) return
    const previous = readView('noticeFilter')
    const filter = stage || (previous && previous.data.filter)
    const index = tabs.findIndex(tab => tab.code === filter)
    this.setData({ ...ctx, tabs })
    this.showFilter(Math.max(0, index))
  },
  canLoad() {
    return checkAccess(this.project)
  },
  showFilter(tabIndex) {
    const filter = this.data.tabs[tabIndex].code
    this.viewKey = 'notices:' + filter
    this.page = 0
    this.setData({ filter, tabIndex })
    if (!restore(this, this.viewKey)) {
      this.setData({ rows: [], total: 0, more: false, loading: true, error: '', failed: false })
    }
  },
  switchTab(e) {
    const index = e.detail.value
    const tab = this.data.tabs[index]
    if (!tab || tab.code === this.data.filter || !this.canLoad()) return
    remember('noticeFilter', { filter: tab.code })
    this.showFilter(index)
    return this.retry()
  },
  async fetchPage(page) {
    const result = await listNotices(this.data.filter, page)
    return { ...result, items: result.items.map(noticeRow) }
  },
  openCell(e) {
    open('event', { id: e.currentTarget.dataset.id })
  },
})
