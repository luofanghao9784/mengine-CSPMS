const { projectRequest } = require('./session')

const noticeFields = [
  { id: 'processingTime', label: '处理时间', date: true, required: true },
  { id: 'recipient', label: '发文对象', unit: true },
  { id: 'cc', label: '抄送单位', unit: true },
  { id: 'reason', label: '事由', area: true, required: true },
  { id: 'content', label: '内容', area: true },
  { id: 'archive', label: '归档', flag: true },
  { id: 'isQuality', label: '质量', flag: true },
  { id: 'isSafety', label: '安全', flag: true },
]

function noticeValues(notice) {
  const result = {}
  for (const { id, flag } of noticeFields) {
    result[id] = flag ? !!notice[id] : (notice[id] || '').trim()
  }
  if (notice.formatting) result.formatting = notice.formatting
  return result
}
function documentFields(notice) {
  return noticeFields.map(({ id, label, flag }) => {
    const value = flag ? (notice[id] ? '是' : '否') : notice[id]
    return { id, label, display: value || '—' }
  })
}
function documents(record) {
  return ['notice', 'contactForm'].filter((key) => record[key]).map((key) => {
    const form = record[key]
    const status = { pending: '待审批', approved: '已通过', rejected: '未通过' }
    return {
      id: form.id, key, title: key === 'notice' ? '监理通知单' : '工作联系单',
      status: record.status === 'draft' ? '草稿' : status[form.approvalStatus],
      pending: form.approvalStatus === 'pending' && !['draft', 'voided'].includes(record.status),
      fields: documentFields(form), images: form.images,
    }
  })
}
async function units() {
  const result = await projectRequest('/daily-records/unit-options')
  return result.items
}
module.exports = { noticeFields, noticeValues, documentFields, documents, units }
