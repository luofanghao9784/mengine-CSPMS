const { formatDate } = require('./catalog')
const { apiBase } = require('./config')
const storageKey = 'cspms.session.' + apiBase
const state = { views: new Map(), date: formatDate(new Date()), session: wx.getStorageSync(storageKey) || null }
const roles = {
  chief: '总监', prof_supervisor: '专业监理工程师', safety_supervisor: '安全监理工程师',
  inspector: '监理员', ext_contractor: '施工单位', ext_owner: '建设单位', ext_authority: '主管部门',
}
const icons = {
  construction: 'building', inspection: 'guard', side_station: 'user', material_inspection: 'file',
  sampling: 'check', review: 'check', acceptance: 'building', check: 'guard', meeting: 'user',
  payment_claim: 'pay', document: 'file', other: 'all',
}

function url(page, params = {}) {
  const query = Object.keys(params).filter((key) => params[key] !== undefined)
    .map((key) => key + '=' + encodeURIComponent(params[key])).join('&')
  return '/pages/' + page + '/' + page + (query ? '?' + query : '')
}
function open(page, params) {
  wx.navigateTo({ url: url(page, params), fail: () => toast.error('页面打开失败，请先返回上一级') })
}
function toast(message, { tone = 'neutral', description = '', source } = {}) {
  const pages = getCurrentPages()
  const page = pages[pages.length - 1]
  if (!page || (source && source !== page)) return
  const feedback = page.selectComponent('#feedback')
  if (feedback) feedback.notify(message, tone, description)
}
toast.success = (message, options) => toast(message, { ...options, tone: 'success' })
toast.error = (message, options) => toast(message, { ...options, tone: 'error' })

// 页内提示被底栏挡住或在屏幕外时才补充轻提示，保留用户的滚动位置。
toast.ifHidden = (page, selector, field, notify) => {
  const message = page.data[field]
  const query = page.createSelectorQuery()
  query.select(selector).boundingClientRect()
  query.select('.ly-foot').boundingClientRect()
  query.exec(([notice, foot]) => {
    const pages = getCurrentPages()
    if (pages[pages.length - 1] !== page || page.data[field] !== message) return
    const bottom = foot ? foot.top : wx.getWindowInfo().windowHeight
    if (!notice || notice.top < 0 || notice.bottom > bottom) notify(message)
  })
}

// 返回动画期间页面栈可能尚未更新，操作结果只交给原来的上一页。
function backWithMessage(source, message, fail = home) {
  const pages = getCurrentPages()
  if (source !== pages[pages.length - 1]) return
  const previous = pages[pages.length - 2]
  wx.navigateBack({
    success() {
      const feedback = previous && previous.selectComponent && previous.selectComponent('#feedback')
      if (feedback) feedback.notify(message, 'success')
    },
    fail,
  })
}
function home() {
  wx.reLaunch({ url: url('index') })
}
function reset() {
  state.session = null
  state.me = null
  clearProject()
  wx.removeStorageSync(storageKey)
}
function loginPage(reason) {
  reset()
  state.loginMessage = reason || ''
  wx.reLaunch({ url: url('account', { mode: 'login' }) })
}
function saveSession(result) {
  reset()
  if (!result.token || !(Date.parse(result.expiresAt) > Date.now())) throw new Error('会话无效，请重新登录')
  state.session = { token: result.token, expiresAt: result.expiresAt, wechat: true }
  wx.setStorageSync(storageKey, state.session)
}
function checkSession() {
  // 旧会话没有绑定小程序范围，升级后重新登录一次，不清理本机草稿。
  if (state.session && state.session.wechat !== true) {
    loginPage()
    return false
  }
  if (state.session && Date.parse(state.session.expiresAt) > Date.now()) return true
  loginPage(state.session ? '登录已过期，请重新登录' : '')
  return false
}

// 切换账号或项目后，旧请求的成功、错误和过期响应都不再影响新页面。
function request(path, method = 'GET', data, options = {}) {
  const { filePath, requestId } = options
  const session = state.session
  const project = state.project
  return new Promise((resolve, reject) => {
    if (!apiBase) return reject(new Error('尚未配置服务地址，请联系管理员'))
    const header = session ? { Authorization: 'Bearer ' + session.token } : {}
    const current = () => session === state.session && project === state.project
    if (requestId) header['Idempotency-Key'] = requestId
    const settings = {
      url: apiBase + path,
      header,
      success(res) {
        if (!current()) return reject(new Error('项目或账号已切换'))
        let body = res.data
        if (filePath && typeof body === 'string') {
          try {
            body = JSON.parse(body)
          } catch {
            // 网关可能返回 HTML 错误页，保留 HTTP 状态交给下方统一处理。
            if (res.statusCode >= 400) body = null
            else return reject(new Error('未能确认上传结果，请核对附件'))
          }
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (filePath && (!body || typeof body.id !== 'string' || !body.id)) {
            return reject(new Error('未收到上传结果，请重试'))
          }
          if (res.statusCode !== 204 && (!body || typeof body !== 'object')) {
            return reject(new Error('服务返回异常，请稍后重试'))
          }
          return resolve(body)
        }
        const message = body && typeof body.message === 'string' ? body.message.trim() : ''
        let hint = '请求未完成，请稍后重试'
        if (res.statusCode >= 500) hint = '服务暂时不可用，请稍后重试'
        else if (message && /[\u4e00-\u9fff]/.test(message) && !/https?:|\b(?:GET|POST|PUT|PATCH|DELETE) \//i.test(message)) hint = message
        else if (filePath && res.statusCode === 413) hint = '文件过大，请缩小后再上传'
        else if (res.statusCode === 403) hint = '当前账号没有操作权限'
        else if (res.statusCode === 401 && !session) hint = '请检查账号和密码'
        const error = new Error(hint)
        error.status = res.statusCode
        if (error.status === 403) clearViews()
        error.code = body && body.code
        if (session && error.status === 401) loginPage('登录已失效，请重新登录')
        reject(error)
      },
      fail({ errMsg }) {
        if (!current()) return reject(new Error('项目或账号已切换'))
        if (/domain|合法域名/i.test(errMsg)) {
          return reject(new Error('微信未允许访问当前服务地址，请联系管理员核对域名配置'))
        }
        const error = new Error(/timeout/i.test(errMsg) ? '连接超时，请检查网络后重试' : '无法连接服务，请检查网络后重试')
        error.offline = true
        reject(error)
      },
    }
    if (filePath) wx.uploadFile({
      ...settings, filePath, name: options.metadata ? 'original' : 'file',
      formData: options.metadata ? { metadata: JSON.stringify(options.metadata) } : {},
    })
    else wx.request({ ...settings, method, data: data || {} })
  })
}

// 同一公司兼岗时，总监只进入自己负责的项目。管理员和其他公司的任职独立判断。
function visibleProjects(me) {
  const tenants = new Map(me.tenants.map((tenant) => [tenant.tenantId, tenant]))
  const chiefTenants = new Set(me.projects
    .filter((p) => p.via === 'member' && p.position === 'chief_supervisor')
    .map((p) => p.tenantId))
  return me.projects.filter((p) => {
    const tenant = tenants.get(p.tenantId)
    if (!tenant) return false
    if (tenant.kind === 'staff' && tenant.role === 'company_admin') return true
    if (p.via !== 'member' || !p.role) return false
    if (tenant.kind !== 'staff' || !chiefTenants.has(p.tenantId)) return true
    return p.position === 'chief_supervisor' && p.role === 'chief'
  })
}

function clearViews() {
  state.views.clear()
  state.approvals = null
}

function clearProject() {
  clearViews()
  state.project = null
  state.access = null
  state.savedRecord = null
  state.savedMessage = null
  state.locationAttempt = null
  state.date = formatDate(new Date())
  if (state.session && state.session.projectId) {
    delete state.session.projectId
    wx.setStorageSync(storageKey, state.session)
  }
}

async function identify() {
  const me = await request('/auth/me')
  state.me = { ...me, projects: visibleProjects(me) }
  if (me.user.mustChangePassword) {
    clearProject()
    wx.reLaunch({ url: url('account', { mode: 'password' }) })
    return false
  }
  if (state.session.projectId) {
    const current = state.me.projects.find((p) => p.projectId === state.session.projectId)
    if (!current || (state.access && (current.role !== state.access.role || current.via !== state.access.via))) {
      clearProject()
    }
  }
  return true
}
async function selectProject(project) {
  const current = state.me.projects.find((p) => p.projectId === project.projectId && p.tenantId === project.tenantId)
  if (!current) throw new Error('项目已不可用，请刷新')
  let access
  try {
    access = await request('/projects/' + current.projectId + '/access')
    if (access.projectId !== current.projectId || access.tenantId !== current.tenantId ||
        access.role !== current.role || access.via !== current.via) {
      const error = new Error('项目权限已变更')
      error.status = 403
      throw error
    }
  } catch (error) {
    if (error.status === 403) {
      state.me.projects = state.me.projects.filter((p) => p.projectId !== current.projectId)
      if (state.session.projectId === current.projectId) clearProject()
    }
    throw error
  }
  if (!state.project || state.project.projectId !== project.projectId) {
    state.savedRecord = null
    state.savedMessage = null
    state.date = formatDate(new Date())
  }
  // 重新校验同一个项目时保留引用，避免打断其他标签页正在进行的请求。
  if (JSON.stringify(state.project) !== JSON.stringify(current) ||
      JSON.stringify(state.access) !== JSON.stringify(access)) {
    clearViews()
    state.project = current
  }
  state.access = access
  state.session.projectId = project.projectId
  wx.setStorageSync(storageKey, state.session)
}
async function bootstrap({ preferActive = false } = {}) {
  if (!checkSession() || !(await identify())) return false
  const projects = state.me.projects
  if (!projects.length) {
    clearProject()
    return true
  }
  // 首次登录没有已选项目时，优先进入授权范围内的在建项目。
  const current = preferActive && !state.session.projectId
    ? projects.find(item => item.status === 'in_progress') || projects[0]
    : projects.find(item => item.projectId === state.session.projectId)
  if (!current && projects.length > 1) {
    clearProject()
    wx.reLaunch({ url: url('account', { mode: 'projects' }) })
    return false
  }
  await selectProject(current || projects[0])
  return true
}
function context() {
  const me = state.me
  const project = state.project
  const access = state.access
  const tenant = me && project && me.tenants.find((item) => item.tenantId === project.tenantId)
  const permissions = access ? access.permissions : []
  const canView = permissions.includes('project.record.view')
  const openProject = !!project && ['in_progress', 'closing'].includes(project.status)
  const writable = canView && openProject
  const canViewEvents = permissions.includes('project.event.view')
  const canViewHome = permissions.includes('project.home.view')
  const contractor = canViewHome && access.role === 'ext_contractor'
  return {
    theme: wx.getAppBaseInfo().theme || 'light',
    date: state.date,
    me: {
      user: me ? me.user.displayName : '',
      phone: me ? me.user.phoneMasked : '',
      unit: tenant ? tenant.tenantName : '',
      title: access ? roles[access.role] || '公司管理员' : '',
    },
    project: project ? project.name : '',
    canView,
    contractor,
    canViewEvents,
    canManageEvents: openProject && canViewEvents && permissions.includes('project.event.manage'),
    canReply: openProject && contractor,
    canViewHome,
    canReview: canView && permissions.includes('project.approval.view'),
    canDecide: writable && permissions.includes('project.approval.view') && permissions.includes('project.approval.decide'),
    canCreate: writable && permissions.includes('project.record.create'),
    canUpdate: writable && permissions.includes('project.record.update_own'),
  }
}
function projectRequest(path, method, data, options) {
  if (!state.project || !context().canView) return Promise.reject(new Error('没有每日记录查看权限'))
  return request('/projects/' + state.project.projectId + path, method, data, options)
}

// 连拍和多栏表单可能同时加载十几张图片，给其他请求留出空间。
const waitingDownloads = []
let activeDownloads = 0
async function downloadProjectFile(path) {
  const { session, project } = state
  const current = () => session === state.session && project === state.project
  if (!session || !project) throw new Error('请先登录并选择项目')
  if (activeDownloads >= 4) await new Promise(resolve => waitingDownloads.push(resolve))
  else activeDownloads++
  try {
    if (!current()) throw new Error('账号或项目已变更')
    const res = await new Promise((resolve, reject) => wx.downloadFile({
      url: apiBase + '/projects/' + project.projectId + path,
      header: { Authorization: 'Bearer ' + session.token },
      success: resolve,
      fail({ errMsg }) {
        if (/domain|合法域名/i.test(errMsg)) return reject(new Error('微信未允许从当前服务下载附件，请联系管理员'))
        reject(new Error(/timeout/i.test(errMsg) ? '下载超时，请重试' : '附件加载失败，请检查网络后重试'))
      },
    }))
    if (!current()) throw new Error('账号或项目已变更')
    if (res.statusCode !== 200) {
      const hints = { 401: '登录已失效，请重新登录', 403: '当前账号没有查看权限', 404: '附件不存在或不可访问' }
      const error = new Error(hints[res.statusCode] || '预览服务暂时不可用，请稍后重试')
      error.status = res.statusCode
      if (error.status === 401) loginPage(error.message)
      throw error
    }
    const headers = res.header || {}
    const type = headers['Content-Type'] || headers['content-type'] || ''
    if (!res.tempFilePath || /text\/html|application\/json/i.test(type)) {
      throw new Error('未收到有效附件，请重试')
    }
    // 网关可能在发出 200 后中断传输，不能把残缺的临时文件存入页面缓存。
    const length = Number(headers['Content-Length'] || headers['content-length'])
    if (length > 0 && !headers['Content-Encoding'] && !headers['content-encoding']) {
      const { stats } = await new Promise((resolve, reject) => wx.getFileSystemManager().stat({
        path: res.tempFilePath, success: resolve, fail: () => reject(new Error('附件已失效，请重新加载')),
      }))
      if (stats.size !== length) throw new Error('附件下载不完整，请重试')
    }
    if (!current()) throw new Error('账号或项目已变更')
    return res.tempFilePath
  } finally {
    const next = waitingDownloads.shift()
    if (next) next()
    else activeDownloads--
  }
}
function guard(write = false) {
  const ctx = context()
  if (!state.me || !ctx.canView || (write && !ctx.canCreate)) {
    home()
    return false
  }
  return checkSession()
}
async function resume(page) {
  if (page.data.mode === 'login' || !state.me || !checkSession()) return
  if (page.data.mode === 'projects') return page.onShow()
  if (page.data.mode === 'password' || !state.project) return
  try {
    const result = await request('/projects/' + state.project.projectId + '/access')
    if (!state.access || result.role !== state.access.role || result.via !== state.access.via ||
        JSON.stringify(result.permissions) !== JSON.stringify(state.access.permissions)) {
      clearViews()
      home()
    }
  } catch (error) {
    if (error.status === 403) {
      clearProject()
      home()
    } else if (error.status !== 401) toast.error(error.message, { source: page })
  }
}
module.exports = {
  url, state, icons, context, request, projectRequest, downloadProjectFile, identify, selectProject, bootstrap,
  checkSession, saveSession, loginPage, guard, home, open, toast, backWithMessage, resume,
}
