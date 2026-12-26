const { state, context, projectRequest, toast } = require('./session')

// 和首页天气文字共用同一条记录。复合天气优先匹配雷暴、冰雪，再匹配普通降雨。
function weatherScene(condition, windPower) {
  if (!condition) return ''
  if (/雷|冰雹/.test(condition)) return 'thunder'
  if (/雪|冻/.test(condition)) return 'snow'
  if (/雨/.test(condition)) return 'rain'
  if (/沙|尘/.test(condition)) return 'dust'
  if (/雾|霾/.test(condition)) return 'fog'
  if (/大风|强风|台风/.test(condition) || Number(windPower) >= 6) return 'wind'
  if (/云/.test(condition)) return 'cloudy'
  if (/阴|冷/.test(condition)) return 'overcast'
  if (/晴|热/.test(condition)) return 'clear'
  return ''
}

module.exports = {
  async refreshWeather(manual = false) {
    const project = state.project
    if (!project || !context().canCreate || (this.weatherRequest && this.weatherRequest.project === project)) return
    // 隐藏后快速回到同一项目时，旧请求也不能覆盖新的图文。
    const request = { project }
    this.weatherRequest = request
    const current = () => project === state.project && this.weatherRequest === request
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
        this.weatherRequest = null
        this.setData({ weatherBusy: false })
      }
    }
  },
  showWeather(record) {
    const scene = record && weatherScene(record.weather, record.windPower)
    const weather = record ? {
      condition: record.weather,
      cover: scene ? '/assets/dashboard/weather/' + scene + '.jpg' : '',
      detail: `${Number(record.minimumTemperature)}～${Number(record.maximumTemperature)}℃ · 风力 ${record.windPower} 级`,
    } : null
    this.setData({ weather })
  },
}
