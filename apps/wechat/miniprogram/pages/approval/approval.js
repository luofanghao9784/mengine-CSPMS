const { restore, recordChanged } = require('../../lib/page-cache')
const { showDock } = require('../../lib/nav-dock')
const { state, context, guard, home, open, projectRequest, toast } = require('../../lib/session')
const { approvalOverview, pendingRecords } = require('../../lib/approvals')
const { pagedList } = require('../../lib/records')
const { searchPage, includesText, fieldSearch } = require('../../lib/field-search')
const { timeText } = require('../../lib/site-photos')

const batchLimit = 50
const emptyBatch = {
  batch: false, selected: {}, selectedCount: 0, returning: false, reason: '', busy: false,
}

function selectable(rows) {
  return rows.filter(row => row.queue === 'records' && row.recordId)
}

// 只整理展示副本，查询和审批继续使用原始数据。
function summaryParts(summary) {
  return (summary || '').split('｜').map(part => part.trim()).filter(Boolean)
    .map((text, index) => ({ index, text }))
}

function shortSummary(parts, title) {
  const details = parts.map(part => part.text).filter(text => text !== title)
  return [...new Set(details)].slice(0, 2).join(' · ')
}

function queueCounts(recordCount, formCount, voidCount) {
  return {
    recordCount, formCount, voidCount, pendingTotal: recordCount + formCount + voidCount,
    multipleQueues: [recordCount, formCount, voidCount].filter(count => count > 0).length > 1,
  }
}

function pending(item, queue) {
  const type = { records: '每日记录', forms: '关联单据', voids: '作废申请' }[queue]
  const parts = summaryParts(item.summary)
  return {
    ...item, id: queue + '-' + item.key, recordId: item.id, queue, type, status: '待审批', tone: 'amber',
    section: queue === 'records' && item.recordDate ? item.recordDate : type, summaryParts: parts,
    preview: queue === 'records' ? shortSummary(parts, item.title) : item.preview,
  }
}

function historyRow(item) {
  const decided = timeText(item.decidedAt)
  const parts = summaryParts(item.targetSummary)
  const summary = parts.map(part => part.text).join('\n')
  return {
    id: item.id, recordId: item.sourceRecordId, notice: item.sourceFormId,
    queue: item.targetType === 'daily_record' ? 'records' : 'forms',
    title: item.typeLabel, type: item.targetDeleted ? '原单已删除' : '已处理',
    section: decided.slice(0, 10), clock: decided.slice(11), reason: item.reason,
    preview: shortSummary(parts, item.typeLabel), deleted: item.targetDeleted,
    archivedSummary: item.targetDeleted || !item.sourceRecordId ? summary : '',
    status: { approved: '已通过', returned: '已退回', rejected: '未通过' }[item.decision],
    tone: item.decision === 'approved' ? 'green' : 'red',
    fields: [
      { label: '摘要', value: item.targetSummary, display: summary },
      { label: '处理意见', value: item.reason },
      { label: '处理时间', value: decided },
    ].filter(field => field.value),
  }
}

async function history(page) {
  const result = await projectRequest('/approvals/logs', 'GET', { view: 'myField', page, pageSize: 20 })
  return { total: result.total, pageSize: 20, items: result.items.map(historyRow) }
}

Page({
  ...pagedList,
  ...fieldSearch,
  data: {
    queue: 'all', handled: false, query: '', rows: [], loading: true,
    ...emptyBatch, batchLimit, hasBatchRows: false, batchSize: 0,
  },
  onShow() {
    if (!guard()) return
    if (!context().canReview || (this.owner && this.owner !== state.project)) return home()
    this.project = this.owner = state.project
    this.session = state.session
    this.viewKey = 'approval'
    if (!this.data.query && !this.data.handled && this.data.queue === 'all') restore(this, this.viewKey)
    this.setData(context())
    const first = state.approvals && state.approvals.first
    if (first) this.setData(queueCounts(first.total, first.forms.length, this.data.canDecide ? first.voids.length : 0))
    showDock(this)
    return this.retry()
  },
  onHide() {
    if (this.data.batch) this.setData(emptyBatch)
    clearTimeout(this.searchTimer)
    this.project = null
    this.sequence = (this.sequence || 0) + 1
  },
  onUnload() { this.onHide() },
  canLoad() {
    return this.project && this.project === state.project && this.session === state.session && guard() && context().canReview
  },
  async pendingPage(page) {
    const queue = this.data.queue
    const sequence = this.sequence
    if (page === 1) {
      const first = await approvalOverview()
      if (!this.canLoad() || this.sequence !== sequence) return { items: [], total: 0, pageSize: 20 }
      const forms = first.forms.map(item => pending(item, 'forms'))
      const voids = context().canDecide ? first.voids.map(item => pending(item, 'voids')) : []
      this.setData(queueCounts(first.total, forms.length, voids.length))
      if (!this.data.batch) showDock(this)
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
  async load(page) {
    if (this.data.busy || (page > 1 && this.data.returning)) return
    if (page === 1) {
      this.exitBatch()
      this.setData({ hasBatchRows: false })
    }
    await pagedList.load.call(this, page)
    if (!this.canLoad() || this.fetching) return
    const batchSize = selectable(this.data.rows).length
    this.setData({ batchSize, hasBatchRows: (!this.data.error || this.data.failed) && batchSize > 1 })
  },
  search(e) {
    if (this.data.busy) return
    this.exitBatch()
    this.setData({ hasBatchRows: false })
    fieldSearch.search.call(this, e)
  },
  reset() {
    if (!this.data.busy) return fieldSearch.reset.call(this)
  },
  applyFilter() {
    if (this.data.busy) return
    this.exitBatch()
    return fieldSearch.applyFilter.call(this)
  },
  retry() {
    this.viewKey = !this.data.handled && this.data.queue === 'all' && !this.data.query ? 'approval' : ''
    return this.load(1)
  },
  switchTab(e) {
    const handled = e.currentTarget.dataset.mode === 'handled'
    if (this.data.busy || !this.canLoad() || handled === this.data.handled) return
    this.setData({ handled, queue: 'all', query: '' })
    return this.applyFilter()
  },
  switchQueue(e) {
    const { queue } = e.currentTarget.dataset
    if (this.data.busy || !this.canLoad() || this.data.queue === queue) return
    if (queue === 'voids' && (!context().canDecide || this.data.handled)) return
    this.setData({ queue })
    return this.applyFilter()
  },
  canBatch() {
    return this.canLoad() && context().canDecide && !this.data.handled && this.data.hasBatchRows
      && (this.data.queue === 'all' || this.data.queue === 'records')
  },
  toggleBatch() {
    if (this.data.busy) return
    if (this.data.batch) return this.exitBatch()
    if (!this.canBatch() || this.fetching) return
    this.setData({ batch: true, dockVisible: false })
    const dock = this.getTabBar && this.getTabBar()
    if (dock) dock.setData({ visible: false })
  },
  exitBatch() {
    if (!this.data.batch) return
    this.setData(emptyBatch)
    showDock(this)
  },
  toggleAll() {
    const { batch, busy, returning, rows, selectedCount, batchSize } = this.data
    if (!batch || busy || returning || !this.canBatch()) return
    const selected = {}
    const clear = selectedCount === batchSize || (batchSize > batchLimit && selectedCount > 0)
    if (!clear) {
      for (const item of selectable(rows).slice(0, batchLimit)) selected[item.id] = true
    }
    this.setData({ selected, selectedCount: Object.keys(selected).length })
  },
  toggleRow(item) {
    if (!this.data.batch || this.data.busy || item.queue !== 'records' || this.data.returning || !this.canBatch()) return
    const selected = { ...this.data.selected }
    if (selected[item.id]) delete selected[item.id]
    else if (this.data.selectedCount >= batchLimit) return toast.error('一次最多选择 50 条')
    else selected[item.id] = true
    this.setData({ selected, selectedCount: Object.keys(selected).length })
  },
  startReturn() {
    if (this.data.batch && !this.data.busy && !this.fetching && this.data.selectedCount && this.canBatch()) {
      this.setData({ returning: true })
    }
  },
  inputReason(e) {
    if (this.data.returning && !this.data.busy) this.setData({ reason: e.detail.value })
  },
  cancelReturn() {
    if (!this.data.busy) this.setData({ returning: false, reason: '' })
  },
  returnBatch() {
    if (!this.data.returning) return
    const reason = this.data.reason.trim()
    if (!reason || reason.length > 500) return toast.error('请填写 1 至 500 字退回原因')
    return this.decideBatch(reason)
  },
  approveBatch() {
    if (!this.data.returning) return this.decideBatch()
  },
  async decideBatch(reason) {
    const { batch, busy, rows, selected, selectedCount } = this.data
    if (!batch || busy || !this.canBatch() || !selectedCount || this.fetching) return
    const ids = selectable(rows).filter(item => selected[item.id]).map(item => item.recordId)
    if (ids.length !== selectedCount || ids.length > batchLimit) return
    const { session, project, sequence } = this
    const current = () => this.sequence === sequence && this.data.batch && this.canBatch()
    this.setData({ busy: true })
    try {
      if (!reason) {
        const result = await new Promise(resolve => this.selectComponent('#feedback').confirm({
          title: '通过所选 ' + ids.length + ' 条每日记录？',
          confirmText: '确认通过', success: resolve,
        }))
        if (!result.confirm || !current()) return
      }
      const result = await projectRequest(reason ? '/approvals/return' : '/approvals/approve', 'POST', {
        targetType: 'daily_record', ids, expectedStatus: 'submitted', ...(reason ? { reason } : {}),
      })
      const confirmed = reason
        ? result && result.decision === 'returned' && result.returnedCount === ids.length && result.reason === reason
        : result && result.approvedCount === ids.length
      if (!confirmed) throw new Error('未确认审批结果，请核对审批状态')
      if (current()) toast.success((reason ? '已退回 ' : '已通过 ') + ids.length + ' 条每日记录')
    } catch (error) {
      if (current()) toast.error(error.offline || error.status >= 500 ? '未确认审批结果，请核对审批状态' : error.message)
    } finally {
      if (this.sequence === sequence) {
        this.setData({ busy: false })
        if (!this.canBatch()) this.exitBatch()
      }
    }
    if (session !== state.session || project !== state.project) return
    for (const id of ids) recordChanged(id)
    if (this.canLoad()) return this.applyFilter()
  },
  openCell(e) {
    if (this.data.busy || !this.canLoad()) return
    const item = this.data.rows.find(row => row.id === e.currentTarget.dataset.id)
    if (!item || !item.recordId || (item.queue === 'voids' && !context().canDecide)) return
    if (this.data.batch) return this.toggleRow(item)
    open('record', { id: item.recordId, notice: item.notice || undefined })
  },
})
