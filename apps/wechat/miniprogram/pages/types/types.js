const { display, restore, trackScroll } = require('../../lib/page-cache')
const { context, icons, guard, open, home } = require('../../lib/session')
const { findRecordGroup } = require('../../lib/catalog')

Page({
  onPageScroll: trackScroll,
  onLoad({ group, query }) {
    if (!guard(true)) return
    const definition = findRecordGroup(group)
    if (!definition) return home()
    this.entries = definition.subTypes.map(({ code, label }) => ({ code, label }))
    this.viewKey = 'types:' + group + ':' + (query || '')
    this.setData({ ...context(), group, label: definition.label, icon: icons[group] })
    if (restore(this, this.viewKey)) return
    const matches = query ? this.entries.filter(item => item.label.includes(query)) : this.entries
    display(this, this.viewKey, {
      entries: matches.length ? matches : this.entries,
      filtered: matches.length > 0 && matches.length < this.entries.length,
    })
  },
  showAll() {
    display(this, this.viewKey, { entries: this.entries, filtered: false })
  },
  choose(e) {
    const entry = this.data.entries[e.currentTarget.dataset.index]
    if (entry && guard(true)) open('edit', { group: this.data.group, kind: entry.code })
  },
})
