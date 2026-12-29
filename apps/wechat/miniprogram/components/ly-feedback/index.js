// 岚云 UI 2.1.0 Feedback。弹层属于当前页面，切换页面时不带走旧提示。
const duration = 2400
const leaveTime = 200
const alertLeaveTime = 150
const limit = 3

Component({
  properties: { raised: Boolean },
  data: { open: false, leaving: false, toasts: [], typing: false },
  lifetimes: {
    attached() {
      this.trackKeyboard = ({ height }) => {
        if (this.data.typing !== (height > 0)) this.setData({ typing: height > 0 })
      }
      wx.onKeyboardHeightChange(this.trackKeyboard)
    },
    detached() {
      wx.offKeyboardHeightChange(this.trackKeyboard)
      clearTimeout(this.closeTimer)
      this.resetTimers()
      if (this.respond) this.respond({ confirm: false })
      this.respond = null
    },
  },
  pageLifetimes: {
    hide() {
      this.clearToasts()
      this.finish(false, true)
    },
  },
  methods: {
    notify(message, tone = 'neutral', description = '') {
      if (this.data.open || !message) return
      const toasts = this.data.toasts.slice()
      const duplicate = toasts.find(item => item.message === message && item.description === description && item.tone === tone)
      if (duplicate && !duplicate.leaving) return
      if (!this.timers) this.timers = new Map()
      if (duplicate || toasts.length === limit) {
        const removed = duplicate || toasts[0]
        toasts.splice(toasts.indexOf(removed), 1)
        clearTimeout(this.timers.get(removed.id))
        this.timers.delete(removed.id)
      }
      const id = (this.sequence || 0) + 1
      this.sequence = id
      toasts.push({ id, message, tone, description, leaving: false })
      this.setData({ toasts })
      this.timers.set(id, setTimeout(() => this.dismiss(id), duration))
    },
    dismiss(id) {
      const index = this.data.toasts.findIndex(item => item.id === id)
      if (index < 0) return
      this.setData({ ['toasts[' + index + '].leaving']: true })
      this.timers.set(id, setTimeout(() => {
        this.timers.delete(id)
        this.setData({ toasts: this.data.toasts.filter(item => item.id !== id) })
      }, leaveTime))
    },
    resetTimers() {
      if (!this.timers) return
      this.timers.forEach(timer => clearTimeout(timer))
      this.timers.clear()
    },
    clearToasts() {
      this.resetTimers()
      if (this.data.toasts.length) this.setData({ toasts: [] })
    },
    confirm({ title, content = '', confirmText, cancelText = '取消', danger = false, sheet = false, success }) {
      if (this.data.open) return success({ confirm: false })
      this.clearToasts()
      clearTimeout(this.closeTimer)
      this.respond = success
      this.setData({ open: true, leaving: false, title, content, confirmText, cancelText, danger, sheet })
    },
    accept() {
      return this.finish(true)
    },
    cancel() {
      return this.finish(false)
    },
    finish(confirm, immediate = false) {
      if (!this.respond && !(immediate && this.data.leaving)) return
      const respond = this.respond
      this.respond = null
      clearTimeout(this.closeTimer)
      const clear = () => this.setData({ open: false, leaving: false, title: '', content: '' })
      if (immediate) {
        clear()
      } else {
        // 立即交回业务操作，只保留退场中的画面。重复点击不会再次提交。
        this.setData({ open: false, leaving: true })
        this.closeTimer = setTimeout(clear, alertLeaveTime)
      }
      if (respond) return respond({ confirm })
    },
    preventScroll() {},
  },
})
