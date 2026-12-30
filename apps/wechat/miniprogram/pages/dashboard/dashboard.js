const weatherActions = require('../../lib/weather')
const { state, bootstrap, guard, context, home, open, url, toast } = require('../../lib/session')
const { display, readView, trackScroll } = require('../../lib/page-cache')
const { showDock } = require('../../lib/nav-dock')
const { loadProjectHome } = require('../../lib/project-home')
const { canViewTeam } = require('../../lib/project-team')
const { overview } = require('../../lib/records')
const { listCell } = require('../records/list')
const { approvalOverview } = require('../../lib/approvals')
const { downloadAttachment } = require('../../lib/record-editor')

const recordCovers = [
  '/assets/site-cover.jpg',
  '/assets/dashboard/records-crane.jpg',
  '/assets/dashboard/records-steel.jpg',
  '/assets/dashboard/records-viaduct.jpg',
]
const refreshInterval = 5 * 60 * 1000

function pickCover(covers, previous) {
  const choices = covers.filter(path => path !== previous)
  return choices[Math.floor(Math.random() * choices.length)]
}

Page({
  ...weatherActions,
  data: {
    loading: true, summary: null, records: null, photos: [], slide: 0, visible: false,
    tasks: [], recent: [], motion: false, held: false,
    initialTop: 0, refreshing: false,
  },
  onLoad() {
    this.setData({ recordCover: pickCover(recordCovers) })
  },
  onReady() {
    // 小程序用 WXSS 的系统动效偏好决定是否自动换图。
    this.createSelectorQuery().select('.ly-hero').fields({ computedStyle: ['transitionDuration'] }, style => {
      if (style && parseFloat(style.transitionDuration) > 0) this.setData({ motion: true })
    }).exec()
  },
  async onShow() {
    this.hidden = false
    if (this.starting) return
    this.starting = true
    try {
      if (!state.project && !(await bootstrap({ preferActive: true }))) return
      if (this.hidden || !guard()) return
      const ctx = context()
      if (!ctx.canViewHome || state.me.user.mustChangePassword) return home()
      if (this.owner && this.owner !== state.project) return home()
      this.project = state.project
      if (!this.owner) {
        this.owner = this.project
        this.view = readView('dashboard')
        if (this.view) {
          this.restoreTop = this.view.top
          this.setData({ ...this.view.data, loading: false })
        }
      }
      this.setData({
        canViewTeam: canViewTeam(),
        canProgress: ctx.canCreate && state.access.permissions.includes('project.archive.upload'),
        visible: true, project: ctx.project, me: ctx.me, theme: ctx.theme, canCreate: ctx.canCreate,
        shortcuts: [
          ...(ctx.canCreate ? [{ page: 'photo', label: '相机', icon: 'entry-camera' }] : []),
          { page: 'calendar', label: '记录日历', icon: 'entry-renew' },
          { page: 'records', label: '全部记录', icon: 'entry-all' },
          ...(ctx.canViewEvents ? [{ page: 'rectifications', label: '整改管理', icon: 'fix' }] : []),
        ],
      })
      showDock(this)
    } catch (error) {
      if (!this.hidden && error.status !== 401) this.setData({ error: error.message, loading: false })
      return
    } finally {
      this.starting = false
    }
    return this.retry()
  },
  onHide() {
    this.hidden = true
    this.cancelPull()
    this.refreshPull = null
    this.project = null
    this.weatherRequest = null
    clearTimeout(this.weatherTimer)
    clearTimeout(this.refreshTimer)
    this.setData({ visible: false, refreshing: false })
  },
  onUnload() {
    this.hidden = true
    this.refreshPull = null
    this.project = null
    this.weatherRequest = null
    clearTimeout(this.weatherTimer)
    clearTimeout(this.refreshTimer)
  },
  trackHomeScroll({ detail }) {
    trackScroll.call(this, detail)
    if (detail.scrollTop > 0) this.pullStart = null
  },
  // 只识别从顶部开始的单指下拉。横滑交给轮播，页面本身不跟随手指回弹。
  startPull({ touches }) {
    const atTop = !this.view || this.view.top === 0
    this.pullStart = atTop && !this.data.refreshing && touches.length === 1 ? touches[0] : null
  },
  cancelPull() {
    this.pullStart = null
  },
  async finishPull({ changedTouches }) {
    const start = this.pullStart
    this.pullStart = null
    if (!start || !this.data.visible || this.data.loading) return
    const end = changedTouches[0]
    const distance = end.clientY - start.clientY
    if (distance < 64 || distance <= Math.abs(end.clientX - start.clientX)) return
    this.refreshPull = start
    this.setData({ refreshing: true })
    try {
      await this.retry()
    } finally {
      if (this.refreshPull === start) {
        this.refreshPull = null
        this.setData({ refreshing: false })
      }
    }
  },
  async retry() {
    clearTimeout(this.refreshTimer)
    if (!this.project) return this.onShow()
    const project = this.project
    if (project !== state.project || !guard()) return
    const ctx = context()
    if (!ctx.canViewHome) return home()
    const sequence = this.sequence = (this.sequence || 0) + 1
    const current = () => project === this.project && project === state.project && sequence === this.sequence
    if (!this.data.summary) this.setData({ loading: true, error: '' })
    if (ctx.canCreate) this.refreshWeather()
    this.refreshTasks(ctx, current)
    try {
      const { summary, records, weather, photos } = await loadProjectHome()
      if (!current()) return
      if (!ctx.canCreate) this.showWeather(weather)
      display(this, 'dashboard', { summary, records })
      this.showTasks()
      this.loadPhotos(photos, current)
      // 仅在首页持续可见时更新数据，换图不会触发接口请求。
      this.refreshTimer = setTimeout(() => {
        if (current()) this.retry()
      }, refreshInterval)
      if (records.recentFrom) {
        await this.loadRecent(records, current)
      } else {
        this.setData({ recent: [], recentError: false })
      }
      // 重建首页时等列表有了高度再恢复位置，用户已滚动则保持当前位置。
      if (current() && this.restoreTop && !this.scrolled) {
        this.setData({ initialTop: this.restoreTop })
        this.restoreTop = 0
      }
    } catch (error) {
      if (!current() || error.status === 401) return
      if (error.status === 403) {
        clearTimeout(this.refreshTimer)
        state.views.delete('dashboard')
        this.view = null
        this.setData({ summary: null, records: null, photos: [], tasks: [], recent: [] })
        return home()
      }
      this.setData({ loading: false, error: error.message })
    }
  },
  async loadRecent(records, current) {
    // 首屏可操作后再读取三条已填报记录，草稿仍从待办进入。
    try {
      const result = await overview({
        view: 'reported', from: records.recentFrom, to: records.date, pageSize: 3,
      })
      if (!current()) return
      const recent = result.items.map(row => listCell(row))
      this.setData({ recent, recentError: false })
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw error
      if (!current()) return
      this.setData({ recentError: true })
    }
  },
  updateWeather() {
    if (!this.project || this.project !== state.project || !context().canViewHome || !context().canCreate) return
    return this.refreshWeather(true)
  },
  async refreshTasks(ctx, current) {
    // 只请求当前账号能处理的事项，不把项目汇总里的退回数当作个人待办。
    const tasks = []
    if (ctx.canCreate && ctx.canUpdate) tasks.push(['drafts', overview({ view: 'mineDraft', pageSize: 1 })])
    if (ctx.canUpdate) tasks.push(['returned', overview({ view: 'mineReturned', pageSize: 1 })])
    if (ctx.canReview) tasks.push(['pending', approvalOverview()])
    const update = { taskError: false }
    await Promise.all(tasks.map(async ([field, request]) => {
      try {
        const result = await request
        update[field] = field === 'pending' ? result.pending : result.total
      } catch (error) {
        update[field] = '—'
        if (error.status !== 401) update.taskError = true
      }
    }))
    if (current()) {
      this.setData(update)
      this.showTasks()
      showDock(this)
    }
  },
  showTasks() {
    const { canUpdate, canCreate, canDecide, canManageEvents } = context()
    const { summary, returned, pending, drafts } = this.data
    const tasks = []
    if (canUpdate && returned > 0) {
      tasks.push({ title: '退回修改', value: returned + ' 份', icon: 'file', page: 'records', view: 'mineReturned' })
    }
    if (canDecide && pending > 0) {
      tasks.push({ title: '待我审批', value: pending + ' 份', icon: 'check', page: 'approval' })
    }
    if (canManageEvents && summary && summary.events) {
      const { review, dispatch } = summary.events
      if (review) tasks.push({ title: '复查整改', value: review + ' 项', icon: 'guard', page: 'rectifications', stage: 'review' })
      if (dispatch) tasks.push({ title: '下发整改通知单', value: dispatch + ' 项', icon: 'fix', page: 'rectifications', stage: 'dispatch' })
    }
    if (canCreate && canUpdate && drafts > 0) {
      tasks.push({ title: '继续填写草稿', value: drafts + ' 份', icon: 'file', page: 'records', view: 'mineDraft' })
    }
    this.setData({ tasks: tasks.map(item => ({ ...item, n: parseInt(item.value, 10),
      label: item.stage === 'dispatch' ? '待下发' : item.view === 'mineDraft' ? '项目草稿' : item.title })) })
  },
  async loadPhotos(files, current) {
    // 首页只保留当前项目最近三张实拍。优先展示已下载的图片，不阻塞首屏。
    const keepProgress = this.progressAdded
    this.progressAdded = false
    const photos = files.map(file => this.data.photos.find(photo => photo.id === file.id)).filter(Boolean)
    if (this.data.photoError) this.setData({ photoError: '' })
    if (photos.some((photo, i) => photo !== this.data.photos[i]) || photos.length !== this.data.photos.length) {
      this.setData({ photos, slide: 0 })
    }
    if (keepProgress && photos.length) this.setData({ slide: 2, held: true })
    for (const file of files) {
      if (!current()) return
      if (photos.some(photo => photo.id === file.id)) continue
      try {
        const src = await downloadAttachment(file.id, 'archive')
        if (!current()) return
        // 图片解码失败时可能已经被移除，后续下载完成不能把坏路径重新放回去。
        const available = [...this.data.photos, { id: file.id, src }]
        const loaded = files.map(item => available.find(photo => photo.id === item.id)).filter(Boolean)
        this.setData({ photos: loaded, ...(keepProgress && loaded.length === 1 ? { slide: 2, held: true } : {}) })
      } catch (error) {
        if (!current() || error.status === 401) return
        this.setData({ photoError: error.message })
      }
    }
  },
  photoFailed(e) {
    this.removeFailedPhoto(e.currentTarget.dataset.src)
  },
  removeFailedPhoto(src) {
    const photos = this.data.photos.filter(photo => photo.src !== src)
    if (photos.length === this.data.photos.length) return
    this.setData({ photos, slide: 0, photoError: '照片已失效，请重新加载' })
  },
  toggleTasks() { this.setData({ expanded: !this.data.expanded }) },
  toggleMotion() { this.setData({ held: !this.data.held }) },
  openCell(e) { this.go({ currentTarget: { dataset: { page: 'record', id: e.currentTarget.dataset.id } } }) },
  hold() {
    if (!this.data.held) this.setData({ held: true })
  },
  changeSlide(e) {
    if (e.detail.source === 'touch') this.hold()
    this.setData({ slide: e.detail.current })
  },
  prepareNextCover(e) {
    const { current, source } = e.detail
    if (source !== 'autoplay' || !this.data.visible || this.data.held || !this.data.motion) return
    // 只有本周填报页随机换图，天气页始终与当前项目的天气一致。
    if (current === 0) {
      this.setData({ recordCover: pickCover(recordCovers, this.data.recordCover) })
    }
  },
  previewPhoto(e) {
    if (!this.project || this.project !== state.project || !guard() || !context().canViewHome) return
    const urls = this.data.photos.map(photo => photo.src)
    const current = urls[e.currentTarget.dataset.index]
    if (current) wx.previewImage({
      current, urls,
      fail: () => this.removeFailedPhoto(current),
    })
  },
  go(e) {
    if (!this.project || this.project !== state.project || !guard()) return
    const ctx = context()
    if (!ctx.canViewHome) return home()
    const { page, view, stage, id } = e.currentTarget.dataset
    if (page === 'team') {
      if (canViewTeam() && this.data.summary && this.data.summary.team) return open('team')
      return
    }
    if (page === 'record' && this.data.recent.some(row => row.id === id)) return open('record', { id })
    if (page === 'account') return open('account', { mode: 'projects' })
    if (page === 'approval' && ctx.canReview) {
      return wx.switchTab({ url: url('approval'), fail: () => toast.error('审批页打开失败，请重试') })
    }
    if (page === 'photo' && ctx.canCreate) {
      if (view === 'progress' && !state.access.permissions.includes('project.archive.upload')) return
      return open('photo', { entry: view === 'progress' ? 'progress' : 'record' })
    }
    if (page === 'groups' && ctx.canCreate) {
      state.date = this.data.records.date
      return open('groups')
    }
    if (page === 'records') {
      if (view === 'week' || view === 'recent') {
        const records = this.data.records
        if (!records) return
        return open('records', { view, day: records.date, from: view === 'week' ? records.weekFrom : records.recentFrom })
      }
      if (view === 'mineReturned' && !ctx.canUpdate) return
      if (view === 'mineDraft' && (!ctx.canCreate || !ctx.canUpdate)) return
      return open('records', { view, day: view === 'reported' ? this.data.records.date : undefined })
    }
    if (page === 'rectifications' && ctx.canViewEvents) return open(page, { stage })
    if (page === 'calendar') return open(page)
    if (page === 'overview') return open('overview')
  },
})
