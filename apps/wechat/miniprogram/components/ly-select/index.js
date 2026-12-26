const { popupPlacement } = require('../popup')

// 岚云 UI 2.1.0 Select。保留原数组下标，搜索后选择仍对应原始业务值。
Component({
  properties: {
    items: Array,
    rangeKey: String,
    selected: { type: Number, value: -1 },
    label: String,
    display: String,
    disabled: Boolean,
    segmented: Boolean,
    variant: { type: String, value: 'pill' },
  },
  data: { open: false, rows: [], query: '', segments: [] },
  observers: {
    'items, rangeKey, segmented'(items, rangeKey, segmented) {
      if (this.data.open) this.close()
      const short = segmented && items.length >= 2 && items.length <= 4
      if (short || this.data.segments.length) {
        const segments = short ? items.map(item => rangeKey ? item[rangeKey] : item) : []
        this.setData({ segments })
      }
    },
    disabled(value) {
      if (value) this.close()
    },
  },
  pageLifetimes: {
    hide() {
      this.close()
    },
    resize({ size }) {
      if (this.data.open && size.windowWidth !== this.windowWidth) this.close()
    },
  },
  methods: {
    show() {
      const { items, rangeKey, disabled, selected } = this.data
      if (disabled || !items.length) return
      this.createSelectorQuery().select('.ly-select').boundingClientRect(rect => {
        if (!rect || this.data.disabled || items !== this.data.items) return
        const searchable = items.length > 8
        const height = 272 + (searchable ? 38 : 0)
        const width = Math.min(Math.max(180, rect.width), 320)
        const { position, maxHeight, windowWidth } = popupPlacement(rect, width, height)
        this.windowWidth = windowWidth
        this.allRows = items.map((item, index) => ({ index, text: rangeKey ? item[rangeKey] : item }))
        this.setData({
          theme: wx.getAppBaseInfo().theme || 'light', open: true, position, searchable, query: '', rows: this.allRows,
          maxHeight: maxHeight - (searchable ? 38 : 0),
          anchor: selected >= 0 ? 'choice-' + selected : '',
        })
      }).exec()
    },
    search(e) {
      const query = e.detail.value
      const term = query.trim().toLowerCase()
      const rows = this.allRows.filter(row => row.text.toLowerCase().includes(term))
      this.setData({ rows, query, anchor: rows.length ? 'choice-' + rows[0].index : '' })
    },
    choose(e) {
      const index = e.currentTarget.dataset.index
      if (this.data.disabled || !Number.isInteger(index) || index < 0 || index >= this.data.items.length) return
      this.close()
      this.triggerEvent('change', { value: index })
    },
    close() {
      if (!this.data.open) return
      this.allRows = []
      this.setData({ open: false, rows: [], query: '' })
    },
    preventScroll() {},
  },
})
