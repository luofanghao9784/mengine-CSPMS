const { DAILY_RECORD_GROUPS } = require('../../lib/catalog')
const { recordCell, loadingCounts } = require('../../lib/records')

const initialFilters = {
  group: 0, kind: 0, filter: '', query: '', kinds: ['全部类型'],
  groups: ['全部分组', ...DAILY_RECORD_GROUPS.map(group => group.label)],
}

function listCell(row) {
  const cell = recordCell(row)
  // 只取前两项摘要，如部位、作业名称，避免标题和摘要重复。
  const parts = row.summary.split('｜', 2).map(part => part.trim())
  const details = parts.filter(part => part && part !== cell.title)
  return { ...cell, subtitle: [...new Set(details)].join(' · ') }
}

const recordList = {
  filters() {
    const { group, kinds, kind, filter, query } = this.data
    return { group, kinds, kind, filter, query }
  },
  queryParams() {
    const { group, kind, query } = this.data
    const selected = DAILY_RECORD_GROUPS[group - 1]
    const type = selected && selected.subTypes[kind - 1]
    const params = {}
    if (this.scope) params.view = this.scope
    if (this.day) {
      params.from = this.day
      params.to = this.day
    }
    if (selected) params.groupCode = selected.code
    if (type) params.subType = type.code
    if (query.trim()) params.q = query.trim()
    return params
  },
  buildSections(rows) {
    const days = []
    for (const row of rows) {
      let day = days[days.length - 1]
      if (!day || day.title !== row.recordDate) {
        day = { title: row.recordDate, rows: [] }
        days.push(day)
      }
      day.rows.push(listCell(row))
    }
    return days
  },
  search(e) {
    clearTimeout(this.timer)
    this.sequence = (this.sequence || 0) + 1
    this.setData({ query: e.detail.value, loading: true, sections: [], more: false, counts: loadingCounts, error: '' })
    this.rememberFilters()
    this.timer = setTimeout(() => this.refresh(), 250)
  },
  reset() {
    this.setData({ query: '' })
    return this.refresh()
  },
  selectGroup(e) {
    const group = Number(e.detail.value)
    const kinds = group ? DAILY_RECORD_GROUPS[group - 1].subTypes.map((type) => type.label) : []
    this.setData({ group, kind: 0, kinds: ['全部类型', ...kinds] })
    return this.refresh()
  },
  selectType(e) {
    this.setData({ kind: Number(e.detail.value) })
    return this.refresh()
  },
}

module.exports = { initialFilters, listCell, recordList }
