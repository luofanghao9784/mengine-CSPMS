const { state, context, projectRequest, toast } = require('./session')

// 首页和记录页沿用同一项目当天的位置及自动更新时机。
module.exports = {
  async refreshWeather(manual = false) {
    const project = state.project
    if (!project || !context().canCreate || this.weatherProject === project) return
    this.weatherProject = project
    const current = () => project === state.project && this.weatherProject === project
    this.setData({ weatherBusy: true, weatherManual: manual })
    try {
      const today = await projectRequest('/weather/today')
      if (!current()) return
      this.weatherDate = today.date
      this.showWeather(today.record)
      clearTimeout(this.weatherTimer)
      const now = Date.now()
      const six = Date.parse(today.date + 'T06:00:00+08:00')
      if (now < six) this.weatherTimer = setTimeout(() => this.refreshWeather(), six + 10000 - now)
      if (!manual && !today.needsLocation) return
      const body = { date: today.date, manual }
      if (today.needsLocation) {
        const key = project.projectId + ':' + today.date
        if (!manual && state.locationAttempt === key) return
        state.locationAttempt = key
        const point = await new Promise((resolve) => {
          if (!wx.getLocation) return resolve(null)
          wx.getLocation({ type: 'wgs84', success: resolve, fail: () => resolve(null) })
        })
        if (!current()) return
        if (!point) {
          if (manual) toast.error('未取得今日位置，请允许定位后再更新', { source: this })
          return
        }
        body.location = {
          latitude: Number(point.latitude.toFixed(2)),
          longitude: Number(point.longitude.toFixed(2)),
        }
      }
      const result = await projectRequest('/weather/refresh', 'POST', body)
      if (!current()) return
      this.showWeather(result.record)
      if (manual) toast.success(result.message || '天气已更新', { source: this })
    } catch (error) {
      if (current() && error.status !== 401) {
        if (manual) toast.error(error.message, { source: this })
        else if (!this.data.weather) this.setData({ weather: { detail: '天气暂不可用' } })
      }
    } finally {
      if (current()) {
        this.weatherProject = null
        this.setData({ weatherBusy: false })
      }
    }
  },
  showWeather(record) {
    const weather = record ? {
      condition: record.weather,
      detail: `${Number(record.minimumTemperature)}～${Number(record.maximumTemperature)}℃ · 风力 ${record.windPower} 级`,
    } : null
    this.setData({ weather })
  },
}
