const { state, toast } = require('../../lib/session')
const { watermarkDetails } = require('../../lib/photo-scenes')

function stampTime(iso) {
  const date = iso ? Date.parse(iso) : Date.now()
  return new Date(date + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
}

function stamp(info, scene, shot, location) {
  const album = shot && shot.source === 'album'
  const lines = [info.project, watermarkDetails(scene),
    [album ? '相册导入' : '现场拍摄', info.author, stampTime(shot && shot.capturedAt)].join(' · ')]
  const sameDay = !shot || stampTime(shot.capturedAt).slice(0, 10) === stampTime().slice(0, 10)
  if (!album) lines.push([shot ? shot.location : location, sameDay && info.weather].filter(Boolean).join(' · '))
  return lines.filter(Boolean)
}

const capture = {
  stopCapture() {
    clearInterval(this.clock)
    this.locationRequest = null
    this.setData({ live: false, ready: false, locating: false, location: '' })
  },
  startCapture() {
    if (this.data.review || !this.info || !this.visible || this.data.live) return
    this.setData({ live: true, ready: false })
    this.updateStamp()
    this.clock = setInterval(() => {
      if (this.data.location && Date.now() - this.locatedAt > 30000) this.locate()
      this.updateStamp()
    }, 1000)
    this.locate()
  },
  updateStamp() {
    const { review, photos, index, scene, location } = this.data
    const shot = review ? photos[index] : null
    if (!this.info || !scene || (review && !shot)) return
    this.setData({ lines: stamp(this.info, scene, shot, location) })
  },
  locate() {
    if (!this.data.live || this.data.locating || !wx.getLocation) return
    const request = {}
    this.locationRequest = request
    this.setData({ locating: true, location: '' })
    wx.getLocation({
      type: 'wgs84', isHighAccuracy: true, highAccuracyExpireTime: 8000,
      success: ({ longitude, latitude }) => {
        if (this.locationRequest !== request || this.project !== state.project) return
        const lng = Math.abs(longitude).toFixed(5) + (longitude < 0 ? '°W' : '°E')
        const lat = Math.abs(latitude).toFixed(5) + (latitude < 0 ? '°S' : '°N')
        this.locatedAt = Date.now()
        this.setData({ location: lng + ' ' + lat })
        this.updateStamp()
      },
      fail: () => {
        if (this.locationRequest === request) this.setData({ location: '' })
      },
      complete: () => {
        if (this.locationRequest === request) this.setData({ locating: false })
      },
    })
  },
  cameraReady(e) {
    if (this.data.live) this.setData({ ready: true, zoom: 1, canZoom: !!(e && e.detail && e.detail.maxZoom >= 2) })
  },
  toggleZoom() {
    if (!this.data.ready || !this.data.canZoom || this.data.busy) return
    const zoom = this.data.zoom === 2 ? 1 : 2
    const camera = wx.createCameraContext()
    if (!camera.setZoom) return this.setData({ canZoom: false })
    camera.setZoom({
      zoom, success: () => { if (this.data.live) this.setData({ zoom }) },
      fail: () => this.setData({ canZoom: false }),
    })
  },
  toggleStamp() {
    this.setData({ hideStamp: !this.data.hideStamp })
  },
  fallback() {
    if (this.visible && this.data.live) this.setData({ system: true, ready: false })
  },
  take() {
    if (!this.data.live || this.data.busy || this.data.started || this.data.photos.length >= 12) return
    if (this.data.system || !this.data.ready) return this.choose('camera')
    // 在快门按下时冻结时间和位置，避免把异步编码完成时的信息写进照片。
    const capturedAt = new Date().toISOString()
    const location = this.data.location
    this.setData({ busy: true })
    wx.createCameraContext().takePhoto({
      quality: 'high',
      success: ({ tempImagePath }) => {
        if (!this.visible || this.project !== state.project) return
        this.append([{ src: tempImagePath, source: 'camera', capturedAt, location }])
      },
      fail: () => {
        this.fallback()
        toast.error('拍摄失败，请使用系统相机', { source: this })
      },
      complete: () => {
        if (this.project === state.project) this.setData({ busy: false })
      },
    })
  },
  album() {
    this.choose('album')
  },
  choose(source) {
    const { busy, photos, started, location } = this.data
    if (busy || started || photos.length >= 12 || !this.data.live) return
    this.setData({ busy: true })
    wx.chooseMedia({
      mediaType: ['image'], sourceType: [source], sizeType: ['original'],
      count: source === 'camera' ? 1 : Math.min(9, 12 - photos.length),
      success: ({ tempFiles }) => {
        if (this.project !== state.project) return
        const capturedAt = new Date().toISOString()
        this.append(tempFiles.map(file => ({
          src: file.tempFilePath, source, capturedAt, location: source === 'camera' ? location : '',
        })))
        this.review()
      },
      fail: ({ errMsg }) => {
        if (!errMsg.includes('cancel')) toast.error('请检查相机或相册权限', { source: this })
      },
      complete: () => {
        if (this.project === state.project) this.setData({ busy: false })
      },
    })
  },
  append(files) {
    const photos = this.data.photos.concat(files)
    if (photos.length > 12) return toast('每组最多 12 张')
    this.setData({ photos, index: photos.length - 1, recent: null, message: '' })
    wx.enableAlertBeforeUnload({ message: '照片尚未保存，确定离开吗？' })
    this.updateSelection()
    if (photos.length === 12) this.review()
  },
  review(index = this.data.index) {
    if (!this.data.photos.length || this.data.review) return
    this.stopCapture()
    this.setData({ review: true })
    wx.setNavigationBarTitle({ title: '确认照片' })
    this.showPhoto(index)
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  continueCapture() {
    if (this.data.busy || this.data.started || this.data.photos.length >= 12) return
    this.setData({ review: false, message: '' })
    wx.setNavigationBarTitle({ title: '相机' })
    this.startCapture()
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  remove() {
    if (this.data.busy || this.data.started) return
    const photos = this.data.photos.slice()
    photos.splice(this.data.index, 1)
    this.setData({ photos, index: Math.max(0, this.data.index - 1), message: '' })
    this.updateSelection()
    if (photos.length) return this.showPhoto(this.data.index)
    wx.disableAlertBeforeUnload()
    this.continueCapture()
  },
}
module.exports = { capture, stampTime }
