const { state, request, checkSession, home } = require('../../lib/session')
const { pullDown } = require('../../lib/page-cache')
const { canViewTeam, teamView, results } = require('../../lib/project-team')

const management = require('./manage')
const pageSize = 24
const catalogSize = 4
const catalogSections = [{ kind: 'areas', label: '区域' }, { kind: 'specialties', label: '专业' }]
const empty = {
  sections: [],
  rows: [], total: 0, expanded: '', summary: null, chief: '', me: null, snapshot: false,
  project: '', more: false, error: '', canManage: false, editor: null, saving: false, issue: '',
}

Page({
  ...management,
  data: { ...empty, tab: 'all', filter: 'all', loading: true, search: '', theme: 'light' },
  onLoad() {
    this.project = state.project
    this.session = state.session
  },
  onShow() {
    this.hidden = false
    return this.retry()
  },
  onHide() {
    this.hidden = true
    this.attempt = null
    this.clearTeam()
  },
  onUnload() {
    this.hidden = true
    this.attempt = null
    this.project = null
    this.session = null
    this.team = null
  },
  onPullDownRefresh: pullDown,
  valid() {
    return !!this.project && this.project === state.project && this.session === state.session && canViewTeam()
  },
  clearTeam() {
    this.team = null
    this.setData({ ...empty, loading: false })
  },
  async retry() {
    if (this.hidden || this.data.saving || this.data.editor) return
    this.clearTeam()
    if (!checkSession()) return
    if (!this.valid()) return home()
    const attempt = {}
    this.attempt = attempt
    this.setData({ loading: true, theme: wx.getAppBaseInfo().theme || 'light' })
    try {
      const data = await request('/projects/' + this.project.projectId + '/team')
      if (this.attempt !== attempt) return
      if (!this.valid()) return home()
      this.applyTeam(data)
    } catch (error) {
      if (this.attempt !== attempt) return
      this.clearTeam()
      if (error.status === 401) return
      if (!this.valid() || error.status === 403 || error.status === 404) {
        state.views.delete('dashboard')
        return home()
      }
      this.setData({ error: error.message })
    }
  },
  applyTeam(data, patch = {}) {
    if (!data.project || data.project.id !== this.project.projectId || !Array.isArray(data.members) ||
        !Array.isArray(data.areas) || !data.summary) throw new Error('未取得本项目团队，请重试')
    this.team = teamView(data)
    const me = this.team.me
    this.setData({
      project: data.project.name, chief: this.team.chief, summary: data.summary,
      me: me ? { lead: me.leads.length, assist: me.assists.length, chief: me.chief } : null,
      snapshot: data.snapshot, loading: false, saving: false, editor: null, issue: '',
      canManage: !!(data.canManage && data.version && !data.snapshot && me && me.chief),
    })
    const filter = this.data.filter
    const unavailable = !data.summary.requiredCount || (filter === 'mine' && !me) || (filter === 'review' && !data.summary.reviewCount)
    this.display({ ...patch, filter: unavailable ? 'all' : filter })
  },
  display(patch, size = pageSize) {
    if (!this.team || this.hidden) return
    if (!this.valid()) {
      this.clearTeam()
      return home()
    }
    const { tab, search, filter } = { ...this.data, ...patch }
    const rows = tab === 'catalog' ? [] : results(this.team, tab, search, filter)
    const visible = rows.slice(0, size).map((row, index) => tab === 'all'
      ? { ...row, start: !index || row.area !== rows[index - 1].area } : row)
    const sections = tab === 'catalog' ? catalogSections.map(section => {
      const items = results(this.team, section.kind, search)
      return { ...section, items: items.slice(0, catalogSize), total: items.length, more: items.length > catalogSize }
    }) : []
    this.setData({ ...patch, sections, rows: visible, total: rows.length, more: rows.length > size, expanded: '' })
  },
  selectTab(event) {
    const { tab } = event.currentTarget.dataset
    if (!['all', 'members', 'catalog'].includes(tab)) return
    this.display({ tab, search: '', filter: 'all' })
  },
  selectFilter(event) {
    const { filter } = event.currentTarget.dataset
    if (this.data.tab !== 'all' || !this.team || !['all', 'mine', 'vacant', 'review'].includes(filter)) return
    if ((filter === 'mine' && !this.data.me) || (filter === 'review' && !this.data.summary.reviewCount)) return
    this.display({ filter })
  },
  search(event) { this.display({ search: event.detail.value }) },
  reset() { this.display({ search: '' }) },
  moreCatalog(event) {
    if (!this.team || this.hidden || this.data.tab !== 'catalog') return
    if (!this.valid()) {
      this.clearTeam()
      return home()
    }
    const { kind } = event.currentTarget.dataset
    const sections = this.data.sections.map(section => {
      if (section.kind !== kind || !section.more) return section
      const limit = section.items.length + pageSize
      const items = results(this.team, kind, this.data.search).slice(0, limit)
      return { ...section, items, more: section.total > limit }
    })
    this.setData({ sections })
  },
  expand(event) {
    if (!this.valid()) {
      this.clearTeam()
      return home()
    }
    const { id } = event.currentTarget.dataset
    if (this.data.rows.some(row => row.id === id && row.expandable)) {
      this.setData({ expanded: this.data.expanded === id ? '' : id })
    }
  },
  more() {
    if (this.data.more) this.display({}, this.data.rows.length + pageSize)
  },
})
