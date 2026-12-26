const { pagedList } = require('../../lib/records')
const { restore } = require('../../lib/page-cache')
const { state, projectRequest, guard, home, context } = require('../../lib/session')
const { timeText } = require('../../lib/site-photos')
const labels = { approved: '已通过', returned: '已退回', rejected: '未通过' }

Page({
  ...pagedList,
  data: { rows: [], loading: true },
  onLoad({ id }) {
    if (!this.canLoad()) return
    if (!/^[0-9a-f-]{36}$/i.test(id)) return home()
    this.project = state.project
    this.id = id
    this.viewKey = 'log:' + id
    restore(this, this.viewKey)
  },
  canLoad() {
    if (!guard()) return false
    if (context().canReview) return true
    home()
    return false
  },
  async fetchPage(page) {
    const result = await projectRequest('/approvals/logs', 'GET', { recordId: this.id, page, pageSize: 20 })
    const items = result.items.map(item => {
      // 每日记录的类型为「分组 / 类型」，关联单据只有名称。
      const [group, type] = item.typeLabel.split(' / ')
      return {
        id: item.id,
        title: type || item.typeLabel,
        group: type ? group : '',
        result: labels[item.decision],
        tone: item.decision === 'approved' ? 'green' : 'red',
        reviewer: item.decidedByName,
        time: timeText(item.decidedAt),
        reason: item.reason || '',
      }
    })
    return { items, total: result.total, pageSize: 20 }
  },
})
