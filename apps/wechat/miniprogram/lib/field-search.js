const { state } = require('./session')
const { loadPages } = require('./records')

// 普通列表保留接口分页。组合筛选时仅扫描已授权的列表，页内只缓存命中项。
async function searchPage(owner, page, fetchPage, matches) {
  const sequence = owner.sequence
  const current = () => owner.sequence === sequence && owner.project === state.project
  if (page === 1 || !owner.matches) {
    const result = await loadPages(async number => {
      const next = await fetchPage(number)
      return { ...next, items: next.items.filter(matches) }
    }, 1, Infinity, current)
    if (!result || !current()) return { items: [], total: 0, pageSize: 20 }
    owner.matches = result.items
  }
  return { items: owner.matches.slice((page - 1) * 20, page * 20), total: owner.matches.length, pageSize: 20 }
}
function includesText(row, query) {
  return [row.title, row.status, ...row.fields.map(field => field.value)].join(' ').toLowerCase().includes(query.trim().toLowerCase())
}
const fieldSearch = {
  search(e) {
    clearTimeout(this.searchTimer)
    this.sequence = (this.sequence || 0) + 1
    this.setData({ query: e.detail.value, loading: true, rows: [], more: false, error: '' })
    this.searchTimer = setTimeout(() => this.applyFilter(), 300)
  },
  reset() {
    this.setData({ query: '' })
    return this.applyFilter()
  },
  applyFilter() {
    clearTimeout(this.searchTimer)
    this.matches = null
    this.page = 0
    this.setData({ rows: [], more: false, error: '', failed: false })
    return this.retry()
  },
}
module.exports = { searchPage, includesText, fieldSearch }
