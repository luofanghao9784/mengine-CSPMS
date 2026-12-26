const { display, restore, trackScroll, pullDown } = require('../../lib/page-cache')
const { showDock } = require('../../lib/nav-dock')
const { state, context, guard, home, open } = require('../../lib/session')
const { approvalOverview, pendingRecords } = require('../../lib/approvals')
const { loadPages } = require('../../lib/records')

Page({
  data: { queue: 'records', records: [], forms: [], voids: [], loading: true },
  onShow() {
    if (!guard()) return
    if (!context().canReview) return home()
    if (this.owner && this.owner !== state.project) return home()
    this.project = state.project
    const first = state.approvals && state.approvals.first
    const data = context()
    if (!this.owner) {
      this.owner = this.project
      restore(this, 'approval')
    }
    if (first && !this.page) {
      this.page = 1
      Object.assign(data, {
        records: first.items, forms: first.forms, voids: first.voids, total: first.total, more: first.total > first.pageSize,
      })
    }
    this.setData({ ...data, loading: !this.page, error: '' })
    showDock(this)
    return this.retry()
  },
  onPageScroll: trackScroll,
  onPullDownRefresh: pullDown,
  onHide() {
    this.project = null
    this.sequence = (this.sequence || 0) + 1
  },
  retry() {
    return this.load(1)
  },
  async load(page) {
    const project = this.project
    if (!project || project !== state.project) return
    const sequence = this.sequence = (this.sequence || 0) + 1
    const current = () => sequence === this.sequence && project === this.project && project === state.project
    this.fetching = true
    if (!this.page || page > 1 || this.data.error) this.setData({ loading: !this.page || page > 1, error: '', failed: false })
    try {
      const first = page === 1 ? await approvalOverview() : null
      if (!current()) return
      const result = await loadPages(number => number === 1 ? first : pendingRecords(number),
        page, Math.max(page, this.page || 1), current)
      if (!result || !current()) return
      const records = page === 1 ? [] : this.data.records
      const seen = new Set(records.map(item => item.id))
      if (first) showDock(this)
      this.page = result.page
      display(this, 'approval', {
        queue: this.data.queue,
        records: records.concat(result.items.filter(item => !seen.has(item.id))),
        forms: first ? first.forms : this.data.forms,
        voids: first ? first.voids : this.data.voids,
        total: result.total, more: result.more,
      })
    } catch (error) {
      if (!current()) return
      if (error.status === 403) {
        state.approvals = null
        return home()
      }
      if (error.status !== 401) this.setData({ error: error.message, failed: page > 1 })
    } finally {
      if (current()) {
        this.fetching = false
        if (this.data.loading) this.setData({ loading: false })
      }
    }
  },
  switchQueue(e) {
    const queue = e.currentTarget.dataset.queue
    if (this.view) this.view.data.queue = queue
    this.setData({ queue })
  },
  openCell(e) {
    const { id, notice } = e.currentTarget.dataset
    open('record', { id, notice: notice || undefined })
  },
  onReachBottom(e) {
    if (this.data.error && (!e || e.type !== 'tap')) return
    if (this.data.queue === 'records' && this.data.more && !this.fetching) return this.load(this.page + 1)
  },
})
