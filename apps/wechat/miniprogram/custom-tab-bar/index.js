const { state, checkSession, context, toast, url } = require('../lib/session')

Component({
  data: { visible: false, items: [], active: 0, origin: -1, pending: 0 },
  methods: {
    select(e) {
      const index = e.currentTarget.dataset.index
      const item = this.data.items[index]
      if (!item || this.data.active === index || this.switching || !checkSession()) return
      const { canView, canViewHome, canReview } = context()
      if (item.page === 'dashboard' && !canViewHome) return
      if (!canView || (item.page === 'approval' && !canReview)) return
      this.switching = true
      // 微信缓存每个标签页的导航，切到目标页时从原来的位置开始滑动。
      this.setData({ origin: -1 })
      state.dockOrigin = this.data.items[this.data.active].page
      wx.switchTab({
        url: url(item.page),
        fail: () => {
          state.dockOrigin = null
          toast.error('切换失败，请重试')
        },
        complete: () => { this.switching = false },
      })
    },
  },
})
