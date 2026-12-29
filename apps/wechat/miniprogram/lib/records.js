const { display, remember, restore, trackScroll, pullDown } = require('./page-cache')
const { state, context, projectRequest, icons, guard, open, home } = require('./session')
const { findRecordSubType, recordGroupLabel } = require('./catalog')
const labels = { draft: '草稿', returned: '已退回', submitted: '待审批', approved: '已通过', voided: '已作废' }
const tones = { returned: 'red', submitted: 'amber', approved: 'green' }

// 查询条件变化时保留状态筛选位，避免手指下方的控件跳动。
const loadingCounts = Object.values(labels).map(label => ({ label, n: '—' }))

function recordCell(row) {
  const type = findRecordSubType(row.groupCode, row.subType)
  return {
    key: row.id,
    id: row.id,
    icon: icons[row.groupCode] || 'file',
    title: type ? type.label : recordGroupLabel(row.groupCode),
    value: labels[row.status],
    tone: tones[row.status] || '',
  }
}

function overview(params) {
  return projectRequest('/records/overview', 'GET', params)
}

// 返回列表时一次替换已浏览的所有页，避免先缩到第一页导致滚动位置丢失。
async function loadPages(fetchPage, start, end, current) {
  const items = []
  const seen = new Set()
  for (let page = start; page <= end; page++) {
    const result = await fetchPage(page)
    if (!current()) return null
    for (const item of result.items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
    const more = page * result.pageSize < result.total
    if (!more || page === end) return { ...result, items, page, more }
  }
}

// 整改通知单与审批日志共用分页。返回时先保留已读页，所有页核对完成后一次更新。
const pagedList = {
  onPageScroll: trackScroll,
  onPullDownRefresh: pullDown,
  onShow() {
    if (this.viewKey) return this.retry()
  },
  onUnload() {
    this.sequence = (this.sequence || 0) + 1
    this.project = null
  },
  retry() {
    return this.load(1)
  },
  async load(page) {
    if (!this.canLoad()) return
    const sequence = this.sequence = (this.sequence || 0) + 1
    const current = () => sequence === this.sequence && this.project === state.project
    this.fetching = true
    const append = page > 1
    if (append || !this.page || this.data.error) {
      this.setData({ loading: append || !this.page, error: '', failed: false })
    }
    try {
      const result = await loadPages(number => this.fetchPage(number), page, Math.max(page, this.page || 1), current)
      if (!result || !current()) return
      const rows = append ? this.data.rows.slice() : []
      const seen = new Set(rows.map(row => row.id))
      for (const row of result.items) {
        if (!seen.has(row.id)) rows.push(row)
      }
      this.page = result.page
      display(this, this.viewKey, { rows, total: result.total, more: result.more })
    } catch (error) {
      if (!current() || error.status === 401) return
      if (error.status === 403 || error.status === 404) {
        state.views.delete(this.viewKey)
        this.setData({ rows: [], more: false })
        return home()
      }
      this.setData({ error: error.message, failed: append })
    } finally {
      if (current()) {
        this.fetching = false
        if (this.data.loading) this.setData({ loading: false })
      }
    }
  },
  onReachBottom(e) {
    if (this.data.error && (!this.data.failed || !e || e.type !== 'tap')) return
    if (this.data.more && !this.fetching && !this.data.loading) return this.load(this.page + 1)
  },
}

const listActions = {
  onPageScroll: trackScroll,
  onPullDownRefresh: pullDown,
  restoreList(key) {
    this.listKey = key
    this.listQuery = null
    if (!restore(this, key)) return false
    if (!this.page) return true
    this.listProject = state.project
    this.listQuery = JSON.stringify(this.listParams())
    return true
  },
  rememberFilters() {
    // 筛选后立即退出时，保留新的条件，不能带回旧条件的列表。
    this.view = remember(this.listKey, this.filters(), 0, 0)
    this.listQuery = null
  },
  listParams() {
    const params = { ...this.queryParams(), pageSize: 20 }
    const status = Object.keys(labels).find(key => labels[key] === this.data.filter)
    if (status) params.status = status
    return params
  },
  filterStatus(e) {
    const label = e.currentTarget.dataset.label
    this.setData({ filter: this.data.filter === label ? '' : label })
    return this.refresh({ keepCounts: true })
  },
  openCell(e) {
    open('record', { id: e.currentTarget.dataset.id })
  },
  onReachBottom(e) {
    if (e && e.type === 'tap' && this.appendFailed && !this.refreshing) return this.retry()
    if (this.data.more && !this.refreshing && !this.data.loading && !this.data.error) return this.refresh({ append: true })
  },
  onUnload() {
    clearTimeout(this.timer)
    this.sequence = (this.sequence || 0) + 1
  },
  retry() {
    return this.refresh({ append: this.appendFailed })
  },
  async refresh({ append = false, keepCounts = false } = {}) {
    if (!guard()) return
    clearTimeout(this.timer)
    const seq = this.sequence = (this.sequence || 0) + 1
    const project = state.project
    const current = () => seq === this.sequence && project === state.project
    const params = this.listParams()
    const query = JSON.stringify(params)
    const cached = this.listProject === project && this.listQuery === query
    const next = append && cached ? this.page + 1 : 1
    this.refreshing = true
    this.appendFailed = false
    if (!cached) {
      this.rememberFilters()
      this.setData({
        ...context(), loading: true, failed: false, error: '', sections: [], more: false, total: null,
        ...(!keepCounts ? { counts: loadingCounts, allCount: '—' } : {}),
      })
    } else if (append || this.data.error) {
      this.setData({ loading: append, failed: false, error: '' })
    }
    try {
      const result = await loadPages(page => overview({ ...params, page }), next,
        cached && !append ? this.page : next, current)
      if (!result || !current()) return
      this.listProject = project
      this.listQuery = query
      this.page = result.page
      const rows = next > 1 ? this.rows : []
      const seen = new Set(rows.map((row) => row.id))
      this.rows = rows.concat(result.items.filter((row) => !seen.has(row.id)))
      const counts = Object.keys(labels).map((key) => ({
        label: labels[key], n: result.byStatus[key] || 0, red: key === 'returned',
      }))
      display(this, this.listKey, {
        ...this.filters(), counts,
        allCount: counts.reduce((n, item) => item.label === labels.voided ? n : n + item.n, 0),
        hasVoided: result.byStatus.voided > 0,
        sections: this.buildSections(this.rows),
        more: result.more, shown: this.rows.length, failed: false,
        total: result.total,
        groupCount: result.groupCount,
        typeCount: result.typeCount,
      })
    } catch (error) {
      if (!current()) return
      if (error.status === 403) {
        this.listQuery = null
        this.rows = []
        state.approvals = null
        if (!this.data.ready) return home()
        this.setData({ canView: false, canCreate: false, sections: [], counts: [], more: false, total: null })
        return
      }
      this.appendFailed = next > 1
      if (error.status !== 401) this.setData({ error: error.message, failed: this.appendFailed })
    } finally {
      if (current()) {
        this.refreshing = false
        if (this.data.loading) this.setData({ loading: false })
      }
    }
  },
}
module.exports = { pagedList, recordCell, overview, listActions, labels, loadingCounts, loadPages }
