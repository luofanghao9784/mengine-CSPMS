const { request, loginPage, open, context, state, identify, home, toast } = require('../../lib/session')

module.exports = {
  menu: [
    { mode: 'profile', label: '个人信息', icon: 'user' },
    { mode: 'projects', label: '切换项目', icon: 'building' },
    { mode: 'password', label: '修改密码', icon: 'key' },
  ],
  async refreshProfile() {
    if (this.refreshingProfile) return
    this.refreshingProfile = true
    const project = state.project
    try {
      if (!(await identify())) return
      if (project && !state.project) return home()
      if (project !== state.project || this.hidden) return
      const { me } = context()
      if (JSON.stringify(me) !== JSON.stringify(this.data.me)) this.setData({ me })
    } catch (error) {
      if (error.status !== 401 && project === state.project) {
        toast('个人信息暂未更新', { source: this })
      }
    } finally {
      this.refreshingProfile = false
    }
  },
  go(e) {
    open('account', { mode: e.currentTarget.dataset.mode })
  },
  logout() {
    if (this.data.busy) return
    this.selectComponent('#feedback').confirm({
      title: '退出当前账号？',
      content: '退出后，本机暂存的记录仍会保留。可随时重新登录。',
      sheet: true, danger: true, confirmText: '确认退出',
      success: async ({ confirm }) => {
        if (!confirm) return
        this.setData({ busy: true })
        try {
          await request('/auth/logout', 'POST')
          loginPage()
        } catch (error) {
          if (error.status !== 401) loginPage('本机已退出，服务端注销未确认')
        }
      },
    })
  },
}
