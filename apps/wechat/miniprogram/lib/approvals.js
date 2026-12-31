const { state, context, projectRequest } = require('./session')
const { timeText } = require('./site-photos')

async function pendingRecords(page) {
  const result = await projectRequest('/approvals/pending', 'GET', { targetType: 'daily_record', page, pageSize: 20 })
  const items = result.items.map(item => {
    const [group, type] = item.typeLabel.split(' / ')
    return {
      id: item.id, key: item.id, title: type || item.typeLabel,
      summary: item.summary, author: item.createdByName, recordDate: item.recordDate,
      fields: [
        { label: '分组', value: type ? group : '' },
        { label: '填报人', value: item.createdByName },
        { label: '记录日期', value: item.recordDate },
        { label: '提交时间', value: item.submittedAt && timeText(item.submittedAt) },
      ].filter(field => field.value),
    }
  })
  return { items, pageSize: 20, total: result.total }
}

// 首页角标和审批页共享首屏请求。只保留展示字段，切换项目或提交后丢弃。
function approvalOverview() {
  if (!state.approvals) state.approvals = {}
  const cache = state.approvals
  if (cache.request) return cache.request
  cache.request = Promise.all([pendingRecords(1), projectRequest('/approvals/instant', 'GET', { includeVoids: '1' })])
    .then(([records, instant]) => {
      const forms = instant.items.map(item => {
        const type = item.kind === 'notice' ? '监理通知单' : '工作联系单'
        return {
          id: item.recordId, key: item.id, notice: item.id, title: item.reason || type,
          author: item.createdByName, preview: [item.reason && type, item.recipient].filter(Boolean).join(' · '),
          fields: [
            { label: '单据类型', value: item.reason ? type : '' },
            { label: '发文对象', value: item.recipient },
            { label: '创建人', value: item.createdByName },
            { label: '创建时间', value: timeText(item.createdAt) },
          ].filter(field => field.value),
        }
      })
      const voids = (context().canDecide && instant.voids || []).map(item => ({
        id: item.recordId, key: item.id, title: item.title || '每日记录',
        author: item.applicant, preview: item.reason, recordDate: item.recordDate,
        fields: [
          { label: '申请人', value: item.applicant },
          { label: '记录日期', value: item.recordDate },
          { label: '作废原因', value: item.reason },
        ],
      }))
      cache.first = { ...records, forms, voids, pending: records.total + forms.length + voids.length }
      return cache.first
    })
    .catch(error => {
      if (error.status === 403 && state.approvals === cache) state.approvals = null
      throw error
    })
    .finally(() => { cache.request = null })
  return cache.request
}

module.exports = { approvalOverview, pendingRecords }
