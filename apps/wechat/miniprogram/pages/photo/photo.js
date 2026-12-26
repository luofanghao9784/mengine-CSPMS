const { context, state, guard, home, projectRequest, toast, backWithMessage, open, url } = require('../../lib/session')
const {
  categories, materialOptions, photoDefinition, formScene, initialScene, sceneOf, changePurpose,
  sceneFields, photoCapacity, validatePhotoScene,
} = require('../../lib/photo-scenes')
const { capture, stampTime } = require('./capture')

Page({
  ...capture,
  data: {
    loading: true, busy: false, photos: [], index: 0, completed: 0, review: false,
    materialOptions, location: '', system: false, live: false,
  },
  onLoad({ field } = {}) {
    if (!guard(true)) return
    this.project = state.project
    let scene = initialScene('photo')
    if (field) {
      const pages = getCurrentPages()
      const previous = pages[pages.length - 2]
      if (!previous || !previous.row || previous.project !== state.project) return home()
      const target = previous.data.groups.find(item => item.code === field)
      if (!target || !target.remaining) return home()
      this.editor = previous
      const row = previous.row
      this.fixed = formScene(row, field)
      if (!this.fixed) return home()
      this.existing = target.count
      const chooseMaterial = row.groupCode === 'material_inspection' && !row.values.category
      scene = this.fixed
      this.setData({ inForm: true, chooseMaterial })
    }
    this.initial = scene
    this.hazards = []
    this.setData({ ...context(), canArchive: state.access.permissions.includes('project.archive.upload') })
    return this.retry()
  },
  onShow() {
    this.visible = true
    if (this.project !== state.project) return
    if (this.transferred) return wx.navigateBack({ fail: home })
    this.startCapture()
  },
  onHide() {
    this.visible = false
    this.stopCapture()
  },
  onUnload() {
    if (this.project === state.project) state.views.delete('purpose')
    this.visible = false
    this.locationRequest = null
    this.project = null
    clearInterval(this.clock)
  },
  async retry() {
    this.setData({ error: '', loading: true })
    try {
      const info = await projectRequest('/site-photos/context')
      if (this.project !== state.project) return
      this.info = info
      this.setData({ author: info.author, weather: info.weather, project: info.project })
      this.renderScene(this.initial)
      this.startCapture()
    } catch (error) {
      if (this.project === state.project) this.setData({ error: error.message })
    } finally {
      if (this.project === state.project) this.setData({ loading: false })
    }
  },
  async loadHazards() {
    if (this.fetching) return
    this.fetching = true
    this.setData({ hazardError: '', hazardEmpty: false })
    try {
      const result = await projectRequest('/daily-records/hazard-options')
      if (this.project !== state.project) return
      this.hazards = result.items.map(({ id, label }) => ({ value: id, label }))
      if (!this.hazards.length) this.setData({ hazardError: '暂无未销项的危大工程', hazardEmpty: true })
      this.setData({ fields: sceneFields(this.data.scene, this.fixed, this.hazards) })
    } catch (error) {
      if (this.project === state.project) this.setData({ hazardError: error.message })
    } finally {
      this.fetching = false
    }
  },
  renderScene(scene) {
    const option = categories.find(item => item.value === scene.category)
    const hazard = scene.category.endsWith('.hazard')
    this.setData({
      scene, purpose: option.label, hazard, message: '',
      materialIndex: Math.max(0, materialOptions.findIndex(item => item.value === scene.category)),
      fields: sceneFields(scene, this.fixed, this.hazards),
    })
    if (hazard && !this.hazards.length) this.loadHazards()
    this.updateStamp()
    this.updateSelection()
  },
  purpose() {
    if (!this.editor && !this.data.busy && !this.data.started) open('purpose')
  },
  setPurpose(category) {
    if (this.data.busy || this.data.started) return
    this.renderScene(changePurpose(this.data.scene, category))
  },
  material(e) {
    this.setPurpose(materialOptions[e.detail.value].value)
  },
  input(e) {
    if (this.data.busy || this.data.started) return
    const { index, mode } = e.currentTarget.dataset
    const field = this.data.fields[index]
    if (field.locked) return
    let value = e.detail.value
    if (field.type === 'select') {
      if (!field.options[value]) return
      value = field.options[value].value
    }
    if (mode === 'clear') value = ''
    if (mode === 'date') value = value + 'T' + field.time
    if (mode === 'time') value = field.date + 'T' + value
    const scene = { ...this.data.scene, [field.key]: value }
    if (field.type === 'select' || mode) return this.renderScene(scene)
    this.setData({ scene, message: '' })
    this.updateStamp()
  },
  updateSelection() {
    const { photos, scene, inForm, canArchive } = this.data
    const capacity = photoCapacity(scene, this.existing)
    const choosing = photos.length > capacity
    let count = choosing ? photos.filter(photo => photo.picked).length : photos.length
    if (count > capacity || (choosing && !this.data.choosing)) {
      photos.forEach(photo => { photo.picked = false })
      count = 0
    }
    const attach = inForm || scene.category !== 'photo'
    const needsPurpose = !attach && !canArchive
    this.setData({
      photos, count, capacity, choosing, needsPurpose,
      action: attach ? 'attach' : 'archive',
      primary: inForm ? '带入表单' : attach || needsPurpose ? '填写记录' : '确认上传',
    })
  },
  toggle() {
    const { photos, index, capacity, count, busy, started } = this.data
    if (busy || started) return
    if (!photos[index].picked && count >= capacity) return toast('最多带入 ' + capacity + ' 张')
    photos[index].picked = !photos[index].picked
    this.updateSelection()
  },
  preview(e) {
    const { photos, busy, review } = this.data
    const { index = photos.length - 1 } = e.currentTarget.dataset
    if (busy || !photos[index]) return
    if (!review) return this.review(index)
    if (index !== this.data.index) this.showPhoto(index)
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  showPhoto(index) {
    this.setData({ index, original: false, photoSize: '' })
    this.updateStamp()
  },
  imageLoaded(e) {
    const current = this.data.photos[this.data.index]
    if (!current || e.currentTarget.dataset.src !== current.src) return
    const { width, height } = e.detail
    const window = wx.getWindowInfo()
    const scale = Math.min((window.windowWidth - 32) / width, window.windowHeight * 0.42 / height, 400 / height)
    this.setData({ photoSize: 'width:' + Math.round(width * scale) + 'px;height:' + Math.round(height * scale) + 'px' })
  },
  toggleOriginal() {
    this.setData({ original: !this.data.original })
  },
  dismiss() {
    if (this.data.busy) return
    if (!this.data.photos.length || (this.data.started && this.data.completed === this.data.count)) {
      return wx.navigateBack({ fail: home })
    }
    this.selectComponent('#feedback').confirm({
      title: '放弃未保存的照片？', content: '还有 ' + (this.data.photos.length - this.data.completed) + ' 张未保存。',
      danger: true, confirmText: '放弃', cancelText: '继续编辑',
      success: ({ confirm }) => {
        if (!confirm) return
        wx.disableAlertBeforeUnload()
        wx.navigateBack({ fail: home })
      },
    })
  },
  async submit() {
    if (this.data.busy || !this.data.review || this.transferred || !guard(true) || this.project !== state.project) return
    const { photos, choosing, capacity, action } = this.data
    const selected = choosing ? photos.filter(photo => photo.picked) : photos
    if (!selected.length || selected.length > capacity) return
    if (action === 'archive' && !this.data.canArchive) return
    const scene = sceneOf(this.data.scene)
    try {
      validatePhotoScene(scene, action === 'attach')
      this.setData({ busy: true, message: '', started: true })
      for (const [position, photo] of selected.entries()) {
        if (photo.id) continue
        const metadata = { ...scene, id: this.info.batchId, position, source: photo.source }
        if (photo.source === 'camera') {
          metadata.capturedAt = photo.capturedAt
          metadata.location = photo.location
        }
        const result = await projectRequest('/site-photos/single', 'POST', null, { metadata, filePath: photo.src })
        if (this.project !== state.project) return
        if (!result.id) throw new Error('未收到保存结果')
        photo.id = result.id
        const index = photos.indexOf(photo)
        this.setData({ ['photos[' + index + '].id']: result.id, completed: position + 1 })
      }
      const ids = selected.map(photo => photo.id)
      const { images } = await projectRequest('/site-photos/selection', 'POST', { ids, action })
      if (this.project !== state.project) return
      wx.disableAlertBeforeUnload()
      if (action === 'attach') {
        if (!images || images.length !== ids.length) throw new Error('影像数量不一致，请重新核对')
        const batch = { scene, ids, images, date: stampTime(selected[0].capturedAt).slice(0, 10) }
        if (this.editor) {
          this.editor.acceptPhotos(batch)
          const pages = getCurrentPages()
          wx.navigateBack({ delta: pages.length - 1 - pages.indexOf(this.editor) })
        } else {
          this.transfer = batch
          const { group, subType } = photoDefinition(scene.category)
          await new Promise((resolve, reject) => wx.navigateTo({
            url: url('edit', { group, kind: subType, camera: '1' }),
            success: resolve, fail: () => reject(new Error('无法打开表单，请重试')),
          }))
          this.transferred = true
        }
        return
      }
      backWithMessage(this, '照片已上传至项目首页')
    } catch (error) {
      if (this.project !== state.project) return
      const partial = this.data.started && this.data.completed < selected.length
      if (!this.data.completed && error.status >= 400 && error.status < 500) {
        this.setData({ started: false })
        this.updateSelection()
      }
      this.setData({ message: (partial ? '第 ' + (this.data.completed + 1) + ' 张未保存，' : '') + error.message }, () => {
        toast.ifHidden(this, '#photo-error', 'message', toast.error)
      })
    } finally {
      if (this.project === state.project) this.setData({ busy: false })
    }
  },
})
