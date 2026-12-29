const { state, context } = require('./session')

const tabs = [
  { page: 'dashboard', label: '首页', icon: 'chart' },
  { page: 'index', label: '记录', icon: 'building' },
  { page: 'approval', label: '审批', icon: 'todo' },
  { page: 'me', label: '我的', icon: 'person' },
]

function showDock(page) {
  const dock = page.getTabBar && page.getTabBar()
  if (!dock) return
  const { canView, canViewHome, canReview, theme } = context()
  const first = canReview && state.approvals && state.approvals.first
  const pending = first ? first.pending : 0
  const items = tabs.filter(item => {
    if (item.page === 'dashboard') return canViewHome
    if (item.page === 'approval') return canReview
    return true
  })
  const active = items.findIndex(item => page.route === 'pages/' + item.page + '/' + item.page)
  const update = { visible: canView && active >= 0, items, active, theme, pending }
  if (state.dockOrigin && active >= 0 && items[active].page !== state.dockOrigin) {
    update.origin = items.findIndex(item => item.page === state.dockOrigin)
    state.dockOrigin = null
  }
  if (page.data.dockVisible !== update.visible) page.setData({ dockVisible: update.visible })
  dock.setData(update)
}

module.exports = { showDock }
