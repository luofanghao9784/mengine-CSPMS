const { display, restore, trackScroll } = require('../../lib/page-cache')
const { context, guard } = require('../../lib/session')
const { categories } = require('../../lib/photo-scenes')

Page({
  onPageScroll: trackScroll,
  data: { group: '', query: '' },
  onLoad() {
    if (!guard(true)) return
    const pages = getCurrentPages()
    this.setData({ theme: context().theme })
    this.owner = pages[pages.length - 2]
    if (!restore(this, 'purpose')) this.update('', '')
  },
  reset() {
    this.update('', '')
  },
  search(e) {
    this.update('', e.detail.value.trim())
  },
  update(group, query) {
    const rows = []
    for (const option of categories) {
      if (group && option.group !== group) continue
      if (query && !option.group.includes(query) && !option.label.includes(query)) continue
      if (option.group && !group) {
        if (!rows.some(row => row.label === option.group)) rows.push({ label: option.group, branch: true })
      } else rows.push(option)
    }
    this.view = null
    display(this, 'purpose', { group, query, rows })
  },
  back() {
    this.update('', this.data.query)
  },
  choose(e) {
    const row = this.data.rows[e.currentTarget.dataset.index]
    if (row.branch) return this.update(row.label, this.data.query)
    if (this.owner && this.owner.setPurpose) this.owner.pendingPurpose = row.value
    wx.navigateBack()
  },
})
