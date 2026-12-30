const { state, request, checkSession, home } = require('../../lib/session')
const { pullDown } = require('../../lib/page-cache')
const { canViewTeam, teamView, results } = require('../../lib/project-team')

const pageSize = 24
const empty = {
  rows: [], total: 0, expanded: '', summary: null, chief: '', me: null, snapshot: false,
  project: '', more: false, error: '',
}

Page({
  data: { ...empty, tab: 'mine', loading: true, search: '', vacant: false },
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
    if (this.hidden) return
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
      if (!data.project || data.project.id !== this.project.projectId || !Array.isArray(data.members) ||
          !Array.isArray(data.areas) || !data.summary) throw new Error('未取得本项目团队，请重试')
      this.team = teamView(data)
      const me = this.team.me
      this.setData({
        project: data.project.name, chief: this.team.chief, summary: data.summary,
        me: me ? { lead: me.leads.length, assist: me.assists.length, chief: me.chief } : null,
        snapshot: data.snapshot, loading: false,
      })
      this.display({ tab: !me && this.data.tab === 'mine' ? 'all' : this.data.tab })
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
  display(patch, size = pageSize) {
    if (!this.team || this.hidden) return
    if (!this.valid()) {
      this.clearTeam()
      return home()
    }
    const { tab, search, vacant } = { ...this.data, ...patch }
    const all = results(this.team, tab, search, vacant)
    this.setData({ ...patch, rows: all.slice(0, size), total: all.length, more: all.length > size, expanded: '' })
  },
  selectTab(event) {
    const { tab } = event.currentTarget.dataset
    if (!['mine', 'all', 'members'].includes(tab) || (tab === 'mine' && !this.data.me)) return
    this.display({ tab, search: '', vacant: false })
  },
  search(event) { this.display({ search: event.detail.value }) },
  reset() { this.display({ search: '', vacant: false }) },
  toggleVacant() {
    if (this.data.tab === 'all') this.display({ vacant: !this.data.vacant })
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
