const { state, context, guard, home, open, url } = require('../../lib/session')
const { menu, go, logout, refreshProfile } = require('../account/menu')
const { showDock } = require('../../lib/nav-dock')
const { overview } = require('../../lib/records')
const { approvalOverview } = require('../../lib/approvals')
const { taskCount } = require('../../lib/rectifications')
const { readView } = require('../../lib/page-cache')
const { draftsForProject } = require('../../lib/field-drafts')

Page({
  data: { menu: menu.filter(item => item.mode !== 'projects') },
  async onShow() {
    if (!guard()) return
    if (state.me.user.mustChangePassword) return home()
    this.hidden = false
    const project = this.project = state.project
    const seq = this.sequence = (this.sequence || 0) + 1
    const ctx = context()
    const cached = ctx.canViewHome && readView('dashboard')
    const summary = cached && cached.data.summary
    this.setData({ ...ctx, local: draftsForProject().length, mine: null, pending: null, tasks: '',
      progress: summary && summary.progressText || '' })
    showDock(this)
    const update = async (request, result) => {
      try {
        const value = await request
        if (!this.hidden && seq === this.sequence && project === state.project) {
          this.setData(result(value))
          showDock(this)
        }
      } catch (error) {
        if (seq !== this.sequence || this.hidden || project !== state.project || error.status === 401) return
        if (error.status === 403) return home()
        this.setData({ statsUnavailable: true })
      }
    }
    this.setData({ statsUnavailable: false })
    await Promise.all([
      refreshProfile.call(this),
      update(overview({ view: 'mine', page: 1, pageSize: 1 }), result => ({ mine: result.byStatus })),
      ctx.canReview && update(approvalOverview(), result => ({ pending: result.pending })),
      (ctx.canManageEvents || ctx.canReply) && ctx.canViewHome && update(taskCount(), tasks => ({ tasks })),
    ])
  },
  onHide() { this.hidden = true },
  onUnload() { this.hidden = true },
  visit(e) {
    const { page, view } = e.currentTarget.dataset
    if (!guard() || state.project !== this.project) return
    const ctx = context()
    if (page === 'approval' && ctx.canReview) return wx.switchTab({ url: url(page) })
    if (page === 'overview' && ctx.canViewHome) return open(page)
    if (page === 'rectifications' && (ctx.canViewEvents || ctx.contractor)) return open(page)
    if (page === 'records' && (view !== 'local' || ctx.canCreate || ctx.canUpdate)) open(page, { view })
  },
  go,
  logout,
})
