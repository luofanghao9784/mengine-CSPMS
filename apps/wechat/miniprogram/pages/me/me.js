const { state, context, guard, home } = require('../../lib/session')
const { menu, go, logout, refreshProfile } = require('../account/menu')
const { showDock } = require('../../lib/nav-dock')

Page({
  data: { menu },
  onShow() {
    if (!guard()) return
    if (state.me.user.mustChangePassword) return home()
    this.setData(context())
    showDock(this)
    return refreshProfile.call(this)
  },
  go,
  logout,
})
