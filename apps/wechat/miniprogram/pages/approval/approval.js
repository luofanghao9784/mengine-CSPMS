const { restore } = require('../../lib/page-cache')
const { showDock } = require('../../lib/nav-dock')
const { state, context, guard, home, open, projectRequest } = require('../../lib/session')
const { approvalOverview, pendingRecords } = require('../../lib/approvals')
const { pagedList } = require('../../lib/records')
const { searchPage, includesText, fieldSearch } = require('../../lib/field-search')
const { timeText } = require('../../lib/site-photos')

function pending(item, queue) {
  const type = { records: '每日记录', forms: '关联单据', voids: '作废申请' }[queue]
  return { ...item, id: queue + '-' + item.key, recordId: item.id, queue, type, status: '待审批', tone: 'amber' }
}

async function history(page) {
  const result = await projectRequest('/approvals/logs', 'GET', { view: 'myField', page, pageSize: 20 })
  return { total: result.total, pageSize: 20, items: result.items.map(item => ({
    id: item.id, recordId: item.sourceRecordId, notice: item.sourceFormId,
    queue: item.targetType === 'daily_record' ? 'records' : 'forms',
    title: item.typeLabel, type: item.targetDeleted ? '原单已删除' : '已处理',
    status: { approved: '已通过', returned: '已退回', rejected: '未通过' }[item.decision],
    tone: item.decision === 'approved' ? 'green' : 'red',
    fields: [
      { label: '摘要', value: item.targetSummary },
      { label: '处理意见', value: item.reason },
      { label: '处理时间', value: timeText(item.decidedAt) },
    ].filter(field => field.value),
  })) }
}

Page({
  ...pagedList,
  ...fieldSearch,
  data: { queue: 'all', handled: false, query: '', rows: [], loading: true },
  onShow() {
    if (!guard()) return
    if (!context().canReview || (this.owner && this.owner !== state.project)) return home()
    this.project = this.owner = state.project
    this.viewKey = 'approval'
    if (!this.data.query && !this.data.handled && this.data.queue === 'all') restore(this, this.viewKey)
    this.setData(context())
    const first = state.approvals && state.approvals.first
    if (first) this.setData({ pendingTotal: first.pending, recordCount: first.total,
      formCount: first.forms.length, voidCount: first.voids.length })
    showDock(this)
    return this.retry()
  },
  onHide() {
    clearTimeout(this.searchTimer)
    this.project = null
    this.sequence = (this.sequence || 0) + 1
  },
  onUnload() { this.onHide() },
  canLoad() {
    return this.project && this.project === state.project && guard() && context().canReview
  },
  async pendingPage(page) {
    const queue = this.data.queue
    const sequence = this.sequence
    if (page === 1) {
      const first = await approvalOverview()
      if (!this.canLoad() || this.sequence !== sequence) return { items: [], total: 0, pageSize: 20 }
      const forms = first.forms.map(item => pending(item, 'forms'))
      const voids = context().canDecide ? first.voids.map(item => pending(item, 'voids')) : []
      this.setData({ pendingTotal: first.total + forms.length + voids.length,
        recordCount: first.total, formCount: forms.length, voidCount: voids.length })
      showDock(this)
      if (queue === 'forms' || queue === 'voids') {
        const items = queue === 'forms' ? forms : voids
        return { items, total: items.length, pageSize: Math.max(1, items.length) }
      }
      const items = first.items.map(item => pending(item, 'records'))
      // 记录的后续页由服务端分页。独立单据与作废只在首屏附加一次。
      if (queue === 'all') items.push(...forms, ...voids)
      return { items, pageSize: first.pageSize, total: first.total }
    }
    const result = await pendingRecords(page)
    return { ...result, items: result.items.map(item => pending(item, 'records')) }
  },
  fetchPage(page) {
    const { query, queue, handled } = this.data
    const fetch = handled ? history : number => this.pendingPage(number)
    if (!query.trim() && !(handled && queue !== 'all')) return fetch(page)
    return searchPage(this, page, fetch, row => (queue === 'all' || row.queue === queue) && includesText(row, query))
  },
  retry() {
    this.viewKey = !this.data.handled && this.data.queue === 'all' && !this.data.query ? 'approval' : ''
    return this.load(1)
  },
  switchTab(e) {
    const handled = e.currentTarget.dataset.mode === 'handled'
    if (!this.canLoad() || handled === this.data.handled) return
    this.setData({ handled, queue: 'all', query: '' })
    return this.applyFilter()
  },
  switchQueue(e) {
    const { queue } = e.currentTarget.dataset
    if (!this.canLoad() || this.data.queue === queue) return
    if (queue === 'voids' && (!context().canDecide || this.data.handled)) return
    this.setData({ queue })
    return this.applyFilter()
  },
  openCell(e) {
    if (!this.canLoad()) return
    const item = this.data.rows.find(row => row.id === e.currentTarget.dataset.id)
    if (!item || !item.recordId || (item.queue === 'voids' && !context().canDecide)) return
    open('record', { id: item.recordId, notice: item.notice || undefined })
  },
})
