const { formatDate } = require('../../lib/catalog')
const { popupPlacement } = require('../popup')

// 记录和相机需要精确到分钟，采用 TimePicker 的 1 分钟间隔。
const numbers = length => Array.from({ length }, (_, index) => String(index).padStart(2, '0'))

Component({
  properties: {
    mode: { type: String, value: 'date' },
    label: String,
    value: String,
    start: String,
    initial: String,
    disabled: Boolean,
    placeholder: String,
  },
  data: {
    open: false, weekdays: ['一', '二', '三', '四', '五', '六', '日'],
  },
  pageLifetimes: {
    hide() {
      this.close()
    },
    resize({ size }) {
      if (size.windowWidth !== this.data.windowWidth) this.close()
    },
  },
  methods: {
    show() {
      if (this.data.disabled) return
      this.createSelectorQuery().select('.ly-select').boundingClientRect(rect => {
        if (!rect || this.data.disabled) return
        const { value, mode, initial, start } = this.data
        if (mode === 'time') {
          const time = value || initial || '09:00'
          const [hour, minute] = (start && time < start ? start : time).split(':')
          this.setData({
            ...popupPlacement(rect, 128, 252), open: true, hour, minute,
            hours: numbers(24), minutes: numbers(60),
          })
          return
        }
        const today = formatDate(new Date())
        const first = value || initial || today
        const [year, month] = (start && first < start ? start : first).split('-').map(Number)
        this.setData({ ...popupPlacement(rect, 268, mode === 'month' ? 226 : 366), today, open: true })
        this.calendar(year, month, mode === 'month')
      }).exec()
    },
    calendar(year, month, monthsOnly) {
      const date = new Date(year, month - 1, 1)
      const offset = (date.getDay() + 6) % 7
      const count = monthsOnly ? 12 : 42
      const cells = Array.from({ length: count }, (_, index) => {
        const day = monthsOnly ? new Date(year, index, 1) : new Date(year, month - 1, 1 - offset + index)
        const value = formatDate(day, monthsOnly ? 'month' : 'date')
        return {
          value, text: monthsOnly ? (index + 1) + ' 月' : day.getDate(),
          outside: !monthsOnly && day.getMonth() !== month - 1,
          disabled: value < this.data.start.slice(0, value.length),
          current: this.data.today.startsWith(value),
          selected: this.data.value.startsWith(value),
        }
      })
      this.setData({ year, month, monthsOnly, cells })
    },
    shift(e) {
      const { year, month, monthsOnly } = this.data
      const date = new Date(year, month - 1 + e.currentTarget.dataset.step * (monthsOnly ? 12 : 1), 1)
      this.calendar(date.getFullYear(), date.getMonth() + 1, monthsOnly)
    },
    toggleMonths() {
      const { year, month, monthsOnly, mode } = this.data
      if (mode === 'date') this.calendar(year, month, !monthsOnly)
    },
    selectHour(e) {
      const hour = e.currentTarget.dataset.hour
      if (hour + ':59' >= this.data.start) this.setData({ hour })
    },
    pick(e) {
      const { value } = e.currentTarget.dataset
      const { start, mode, year, disabled, open } = this.data
      if (!open || disabled || !value || value < start.slice(0, value.length)) return
      if (mode === 'date' && value.length === 7) return this.calendar(year, Number(value.slice(5)), false)
      this.close()
      this.triggerEvent('change', { value })
    },
    close() {
      if (this.data.open) this.setData({ open: false })
    },
    preventScroll() {},
  },
})
