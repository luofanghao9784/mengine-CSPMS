const { context, state } = require('../../lib/session')
const { downloadAttachment } = require('../../lib/record-editor')

// 列表只加载即将进入视口的预览。未授权、断网或图片失效时保留类型图标。
Component({
  properties: { file: String, fallback: String },
  data: { src: '' },
  lifetimes: {
    attached() {
      this.project = state.project
      this.session = state.session
    },
    ready() {
      if (!this.createIntersectionObserver) return this.show()
      this.observer = this.createIntersectionObserver().relativeToViewport({ bottom: 80 })
      this.observer.observe('.cover', entry => {
        if (entry.intersectionRatio > 0) this.show()
      })
    },
    detached() {
      this.project = null
      if (this.observer) this.observer.disconnect()
    },
  },
  observers: {
    file() {
      this.setData({ src: '' })
      if (this.visible) this.show()
    },
  },
  methods: {
    async show() {
      this.visible = true
      const file = this.data.file
      const valid = () => this.project && this.project === state.project && this.session === state.session &&
        this.data.file === file && context().canView
      if (!file || !valid() || this.data.src || this.loading === file) return
      this.loading = file
      try {
        const src = await downloadAttachment(file)
        if (valid()) this.setData({ src })
      } catch (error) {
        if (valid() && error.status !== 401) this.failed()
      } finally {
        if (this.loading === file) this.loading = null
      }
    },
    failed() {
      if (this.data.src) this.setData({ src: '' })
    },
  },
})
