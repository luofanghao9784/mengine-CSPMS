const { display, restore, trackScroll } = require('../../lib/page-cache')
const { DAILY_RECORD_GROUPS } = require('../../lib/catalog')
const { context, icons, open, guard } = require('../../lib/session')

Page({
  onPageScroll: trackScroll,
  onLoad() {
    if (!guard(true)) return
    this.setData(context())
    if (!restore(this, 'groups')) this.filter('')
  },
  search(e) {
    this.filter(e.detail.value)
  },
  reset() {
    this.filter('')
  },
  filter(query) {
    const key = query.trim()
    const groups = []
    for (const group of DAILY_RECORD_GROUPS) {
      const matched = group.subTypes.filter(type =>
        group.label.includes(key) || type.label.includes(key))
      if (!matched.length) continue
      groups.push({
        label: group.label, code: group.code, icon: icons[group.code], count: matched.length,
        matches: key && !group.label.includes(key) ? matched.map(type => type.label).join('、') : '',
      })
    }
    this.view = null
    display(this, 'groups', { groups, query })
  },
  choose(e) {
    const group = this.data.groups.find(item => item.code === e.currentTarget.dataset.code)
    if (group) open('types', { group: group.code, query: group.matches ? this.data.query.trim() : undefined })
  },
})
