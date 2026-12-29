const { context, state, guard, home } = require('../../lib/session')
const { formatDate } = require('../../lib/catalog')
const { draftsForProject, continueLocal } = require('../../lib/field-drafts')
const { listCell } = require('../records/list')
const { overview, pagedList, listActions } = require('../../lib/records')
const { readView, remember, restore } = require('../../lib/page-cache')

function monthCells(year, month, last, byDate = {}) {
  const cells = []
  const pad = (new Date(year, month - 1, 1).getDay() + 6) % 7
  for (let n = 1 - pad; n <= last; n++) {
    const date = formatDate(new Date(year, month - 1, n))
    cells.push({ date, n, count: byDate[date] || 0 })
  }
  return cells
}

Page({
  ...pagedList,
  continueLocal,
  openCell: listActions.openCell,
  data: { rows: [] },
  onLoad() {
    if (!guard()) return
    this.project = state.project
    this.setData({
      ...context(), today: formatDate(new Date()), weekdays: ['一', '二', '三', '四', '五', '六', '日'],
    })
    const last = readView('calendar')
    this.selectedDate = last ? last.data.date : state.date
    return this.month(last ? last.data.month : this.selectedDate.slice(0, 7))
  },
  onHide() {
    this.hidden = true
  },
  onShow() {
    if (!this.hidden) return
    this.hidden = false
    this.setData({ today: formatDate(new Date()) })
    return this.retry()
  },
  onUnload() {
    // 日历内可能跨天或保存过历史记录，退出时让记录页查询今天。
    if (this.project && this.project === state.project) state.date = formatDate(new Date())
    pagedList.onUnload.call(this)
  },
  month(value) {
    if (this.project !== state.project || !guard()) return
    this.setData({ drafts: draftsForProject() })
    remember('calendar', { month: value, date: this.selectedDate })
    const date = this.selectedDate.slice(0, 7) === value ? this.selectedDate : ''
    return Promise.all([this.loadMonth(value), this.showDay(date)])
  },
  async loadMonth(value) {
    const [year, month] = value.split('-').map(Number)
    const last = new Date(year, month, 0).getDate()
    // 月份标记和当天列表独立更新，选日不会中断整月统计。
    const seq = this.monthSequence = (this.monthSequence || 0) + 1
    const current = () => seq === this.monthSequence && this.project === state.project
    const localDays = {}
    for (const row of this.data.drafts) {
      if (row.date) localDays[row.date] = true
    }
    this.setData({ localDays })
    const key = 'month:' + value
    if (this.data.month !== value) {
      const cached = readView(key)
      this.setData({
        month: value, cells: cached ? cached.data.cells : monthCells(year, month, last),
        monthLoading: !cached, monthError: '',
      })
    } else if (this.data.monthError) {
      this.setData({ monthError: '', monthLoading: true })
    }
    try {
      const { byDate } = await overview({ from: value + '-01', to: value + '-' + last, pageSize: 1 })
      if (!current()) return
      const cells = monthCells(year, month, last, byDate)
      remember(key, { cells })
      if (this.data.monthLoading || JSON.stringify(this.data.cells) !== JSON.stringify(cells)) {
        this.setData({ cells, monthLoading: false })
      }
    } catch (error) {
      if (!current() || error.status === 401) return
      if (error.status === 403) return home()
      this.setData({ monthError: error.message, monthLoading: false })
    }
  },
  showDay(date) {
    this.setData({ localRows: this.data.drafts.filter(row => date && row.date === date) })
    const key = date ? 'calendar-day:' + date : ''
    if (this.viewKey !== key) {
      this.viewKey = key
      this.page = 0
      this.setData({ date })
      if (!date || !restore(this, key)) {
        this.setData({ rows: [], total: 0, more: false, loading: !!date, error: '', failed: false })
      }
    }
    if (!date) {
      // 翻到未选中日期的月份时，忽略上一天尚未返回的分页请求。
      this.sequence = (this.sequence || 0) + 1
      this.view = null
      this.fetching = false
      return
    }
    return this.load(1)
  },
  canLoad() {
    return this.project === state.project && !!this.data.date && guard()
  },
  async fetchPage(page) {
    const { date } = this.data
    const result = await overview({ from: date, to: date, page, pageSize: 20 })
    const ids = new Set(this.data.localRows.map(row => row.recordId).filter(Boolean))
    return { ...result, items: result.items.map(row => listCell(row, ids)) }
  },
  switchMonth(e) {
    const [year, month] = this.data.month.split('-').map(Number)
    return this.month(formatDate(new Date(year, month - 1 + Number(e.currentTarget.dataset.step), 1)).slice(0, 7))
  },
  pickMonth(e) {
    return this.month(e.detail.value)
  },
  retry() {
    return this.month(this.data.month)
  },
  choose(e) {
    if (this.project !== state.project || !guard()) return
    const { date } = e.currentTarget.dataset
    const month = date.slice(0, 7)
    if (date === this.data.date && this.fetching) return
    this.selectedDate = date
    if (month !== this.data.month) return this.month(month)
    remember('calendar', { month, date })
    return this.showDay(date)
  },
})
