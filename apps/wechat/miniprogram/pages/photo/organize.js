const { state, guard, projectRequest, toast } = require('../../lib/session')
const { readBatch, saveBatch, discardBatch } = require('../../lib/camera-drafts')
const { initialScene } = require('../../lib/photo-scenes')

// 只有尚未开始上传的独立拍摄组允许拆分。表单补拍始终锁定原栏。
function editable(page) {
  return page.project === state.project && !page.editor && !page.data.started &&
    !page.data.busy && page.data.photos.length && guard(true)
}
const organize = {
  arrange() {
    if (!editable(this)) return
    const field = this.data.fields.find(item => item.key === 'part' && !item.locked)
    this.setData({ organizing: true, chosen: [], marks: {}, newPart: '', partLabel: field ? field.label : '', message: '' })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  pickShot(e) {
    if (!this.data.organizing || !editable(this)) return
    const index = Number(e.currentTarget.dataset.index)
    if (!this.data.photos[index]) return
    const marks = { ...this.data.marks, [index]: !this.data.marks[index] }
    const chosen = Object.keys(marks).filter(key => marks[key]).map(Number)
    this.setData({ chosen, marks })
  },
  inputPart(e) {
    if (this.data.organizing && !this.data.busy) this.setData({ newPart: e.detail.value })
  },
  cancelArrange() {
    if (!this.data.busy) this.setData({ organizing: false, marks: {}, chosen: [], message: '' })
  },
  async separate() {
    if (!this.data.organizing || !editable(this)) return
    const { chosen, photos, scene, partLabel, newPart } = this.data
    const part = newPart.trim()
    if (chosen.length >= photos.length || (partLabel && !part)) return
    const moving = photos.filter((shot, index) => chosen.includes(index))
    const rest = photos.filter((shot, index) => !chosen.includes(index))
    const next = { ...initialScene(scene.category), part }
    this.setData({ busy: true, message: '' })
    try {
      const info = await projectRequest('/site-photos/context')
      if (this.project !== state.project || !guard(true)) return
      if (!info.batchId || info.batchId === this.info.batchId || readBatch(info.batchId)) throw new Error('未取得新批次，请重试')
      // 两组分开存放，原组提交失败则撤销新组。不会让两个清单共享同一个本机文件。
      const moved = moving.length ? saveBatch(info.batchId, { scene: next, photos: moving, choosing: false }) : []
      try {
        saveBatch(this.info.batchId, { scene, photos: rest, choosing: false })
      } catch (error) {
        if (moving.length) discardBatch(info.batchId)
        throw error
      }
      this.info = info
      this.setData({ photos: moved, index: 0, choosing: false, completed: 0, organizing: false, marks: {}, chosen: [],
        author: info.author, weather: info.weather, storageWarning: '' })
      this.renderScene(next)
      if (moving.length) this.showPhoto(0)
      else {
        wx.disableAlertBeforeUnload()
        this.setData({ review: false })
        wx.setNavigationBarTitle({ title: '相机' })
        this.startCapture()
      }
      toast.success('原组已存入本机暂存', { source: this })
    } catch (error) {
      if (this.project === state.project) this.setData({ message: error.message })
    } finally {
      if (this.project === state.project) this.setData({ busy: false })
    }
  },
}
module.exports = { organize }
