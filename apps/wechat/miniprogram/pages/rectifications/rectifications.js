const { fieldSearch, searchPage, includesText } = require('../../lib/field-search')
const { pagedList } = require('../../lib/records')
const { readView, remember, restore } = require('../../lib/page-cache')
const { context, state, open } = require('../../lib/session')
const { stages, checkAccess, listNotices, noticeCell } = require('../../lib/rectifications')
const { timeText } = require('../../lib/site-photos')

function noticeRow(item) {
  const { id, title, value, tone } = noticeCell(item)
  const source = item.source || item
  const party = item.contractor || source.recipient || item.assignedBy || ''
  const partyLabel = item.contractor ? '责任单位' : source.recipient ? '发文对象' : '下发人'
  const fields = party ? [{ label: partyLabel, value: party }] : []
  let schedule = ''
  if (item.assignedAt) {
    const due = timeText(item.dueAt).slice(0, 10)
    schedule = '截止 ' + due
    fields.push({ label: '整改期限', value: due, overdue: item.overdue })
  } else if (source.processingTime) {
    schedule = '处理 ' + source.processingTime
    fields.push({ label: '处理时间', value: source.processingTime })
  }
  return { id, title, overdue: !!item.overdue, status: value, tone: tone || 'amber', party, schedule, fields }
}

Page({
  ...pagedList,
  ...fieldSearch,
  data: { query: '', overdue: false, filter: 'notices', tabIndex: 0, rows: [], loading: true },
  onLoad({ stage } = {}) {
    this.project = state.project
    const ctx = context()
    const tabs = Object.keys(stages)
      .filter((code) => !ctx.contractor || code !== 'dispatch')
      .map((code) => ({ code, label: stages[code] }))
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
    this.viewKey = this.filterKey(filter)
    this.page = 0
    this.setData({ filter, tabIndex })
    if (!restore(this, this.viewKey)) {
      this.setData({ rows: [], total: 0, more: false, loading: true, error: '', failed: false })
    }
  },
  switchTab(e) {
    const index = Number(e.currentTarget.dataset.index)
    const tab = this.data.tabs[index]
    if (!tab || tab.code === this.data.filter || !this.canLoad()) return
    clearTimeout(this.searchTimer)
    remember('noticeFilter', { filter: tab.code })
    this.showFilter(index)
    return this.retry()
  },
  onUnload() {
    clearTimeout(this.searchTimer)
    pagedList.onUnload.call(this)
  },
  toggleLate() {
    if (!this.canLoad()) return
    this.setData({ overdue: !this.data.overdue })
    return this.applyFilter()
  },
  filterKey(filter) {
    return 'notices:' + filter + (this.data.overdue ? ':late' : '') + ':' + this.data.query.trim()
  },
  retry() {
    this.viewKey = this.filterKey(this.data.filter)
    return this.load(1)
  },
  fetchPage(page) {
    const { filter, overdue, query } = this.data
    const fetch = async number => {
      const result = await listNotices(filter, number)
      return { ...result, items: result.items.map(noticeRow) }
    }
    if (!query.trim() && !overdue) return fetch(page)
    return searchPage(this, page, fetch, row => (!overdue || row.overdue) && includesText(row, query))
  },
  openCell(e) {
    if (!this.canLoad() || !this.data.rows.some(row => row.id === e.currentTarget.dataset.id)) return
    open('event', { id: e.currentTarget.dataset.id })
  },
})
