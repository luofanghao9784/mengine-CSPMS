const {
  state, context, request, identify, selectProject, saveSession, checkSession, loginPage, home, url,
} = require('../../lib/session')
const { menu, go, logout, refreshProfile } = require('./menu')

function enterDashboard() {
  wx.reLaunch({ url: url('dashboard') })
}

// 已有项目只能从首页或“我的”切换。无已选项目时保留登录流程的首次选择。
function canChooseProject() {
  const pages = getCurrentPages()
  const source = pages[pages.length - 2]
  if (!source) return !state.project
  return source.route === 'pages/dashboard/dashboard' || source.route === 'pages/me/me' ||
    (source.route === 'pages/account/account' && source.data.mode === 'me')
}

const titles = {
  me: '我的', projects: '切换项目', profile: '个人信息', password: '修改密码', login: '登录',
}
Page({
  data: {
    projects: [],
    menu,
  },
  onLoad({ mode }) {
    const loginMessage = mode === 'login' ? state.loginMessage : ''
    if (loginMessage) state.loginMessage = ''
    this.setData({ mode: titles[mode] ? mode : 'me', loginMessage: loginMessage || '' })
    wx.setNavigationBarTitle({ title: titles[this.data.mode] })
  },
  async onShow() {
    this.hidden = false
    const mode = this.data.mode
    if (mode === 'login') {
      if (state.session) return enterDashboard()
      return this.setData(context())
    }
    if (!checkSession()) return
    if (!state.me || (state.me.user.mustChangePassword && mode !== 'password')) return home()
    if (mode === 'projects' && !canChooseProject()) return home()
    this.setData({ ...context(), forced: state.me.user.mustChangePassword })
    if (mode === 'profile' || mode === 'me') return refreshProfile.call(this)
    if (mode !== 'projects') return
    await this.perform(() => this.refreshProjects())
  },
  retry() {
    return this.onShow()
  },
  async refreshProjects() {
    this.setData({ projects: [] })
    const previous = state.project
    if (!(await identify())) return
    if (previous && !state.project) return home()
    if (this.hidden) return
    const projects = state.me.projects.map((p) => {
      const tenant = state.me.tenants.find((t) => t.tenantId === p.tenantId)
      return {
        id: p.projectId, name: p.name, unit: tenant ? tenant.tenantName : '',
        active: !!state.project && p.projectId === state.project.projectId,
      }
    })
    this.setData({ ...context(), projects }, () => {
      if (!this.hidden && this.projectTop && projects.length) {
        wx.pageScrollTo({ scrollTop: this.projectTop, duration: 0 })
      }
    })
  },
  onPageScroll({ scrollTop }) {
    if (this.data.mode === 'projects' && this.data.projects.length) this.projectTop = scrollTop
  },
  onHide() {
    this.hidden = true
    if (this.data.mode === 'projects') this.setData({ projects: [] })
  },
  async perform(task) {
    if (this.data.busy) return
    this.setData({ busy: true, error: '', errorField: '', loginMessage: '' })
    try {
      await task()
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ busy: false })
    }
  },
  go,
  switchProject(e) {
    if (this.hidden || this.data.mode !== 'projects' || !canChooseProject()) return
    if (!checkSession() || this.data.busy) return
    const id = e.currentTarget.dataset.id
    const project = state.me.projects.find((p) => p.projectId === id)
    if (!project || !this.data.projects.some((item) => item.id === id)) return this.onShow()
    const wasCurrent = state.project && state.project.projectId === id
    return this.perform(async () => {
      try {
        await selectProject(project)
        enterDashboard()
      } catch (error) {
        this.setData({ projects: [] })
        if (error.status !== 403) throw error
        if (wasCurrent) return home()
        await this.refreshProjects()
      }
    })
  },
  clearError(e) {
    const { busy, errorField, error, loginMessage } = this.data
    if (busy || (!error && !loginMessage)) return
    const field = e.currentTarget.dataset.field
    if (errorField && errorField !== field && !(errorField === 'repeat' && field === 'pass')) return
    this.setData({ error: '', errorField: '', loginMessage: '' })
  },
  enter(e) {
    const { phone, password } = e.detail.value
    if (!phone.trim()) return this.setData({ errorField: 'phone', error: '请填写账号' })
    if (!password) return this.setData({ errorField: 'password', error: '请填写密码' })
    return this.perform(async () => {
      const result = await request('/auth/login', 'POST', { phone: phone.trim(), password, wechat: true })
      saveSession(result)
      enterDashboard()
    })
  },
  password(e) {
    const { oldPass, pass, repeat } = e.detail.value
    if (!oldPass) return this.setData({ errorField: 'oldPass', error: '请填写当前密码' })
    if (!pass) return this.setData({ errorField: 'pass', error: '请填写新密码' })
    if (!repeat) return this.setData({ errorField: 'repeat', error: '请再次输入新密码' })
    if (pass !== repeat) return this.setData({ errorField: 'repeat', error: '两次输入的新密码不一致' })
    return this.perform(async () => {
      const result = await request('/auth/change_password', 'POST', {
        oldPassword: oldPass, newPassword: pass, confirmPassword: repeat,
      })
      if (!result || !result.token) return loginPage('密码已修改，请重新登录')
      saveSession(result)
      enterDashboard()
    })
  },
  logout,
})
