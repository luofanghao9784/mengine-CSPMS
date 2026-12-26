const { context, state, request, home, checkSession } = require('./session')
const { timeText } = require('./site-photos')

const stages = {
  notices: '全部', dispatch: '待下发', waiting: '待回复', review: '待复查', completed_notices: '已完成',
}

function stageOf(item) {
  if (item.status === 1) return 'completed_notices'
  if (!item.assignedAt) return 'dispatch'
  const pending = item.replies ? item.replies.some((reply) => reply.passed === null) : item.awaitingReview
  return pending ? 'review' : 'waiting'
}

function actionOf(item) {
  const ctx = context()
  const stage = stageOf(item)
  if (stage === 'waiting' && ctx.canReply) return '回复整改'
  if (ctx.canManageEvents && !ctx.contractor) {
    if (stage === 'dispatch') return '下发整改'
    if (stage === 'review') return '整改复查'
  }
  return ''
}

function checkAccess(project) {
  const ctx = context()
  if (!project || project !== state.project || (!ctx.canViewEvents && !ctx.contractor)) {
    home()
    return false
  }
  return checkSession()
}

// 施工单位只能从本单位的首页收件清单读取，不能使用内部事件或每日记录的详情接口。
function send(path, method, data) {
  const ctx = context()
  if (!state.project || !(ctx.canViewEvents || ctx.contractor)) throw new Error('无权查看整改通知单')
  return request('/projects/' + state.project.projectId + path, method, data)
}
async function taskCount() {
  const { contractor, events } = await send('/home/tasks')
  if (context().contractor) return (contractor ? contractor.total : 0) + ' 项待回复'
  return events ? events.dispatch + ' 待下发 · ' + events.review + ' 待复查' : ''
}

async function inbox() {
  const result = await send('/home')
  return result.rectifications
}
async function listNotices(filter, page) {
  const pageSize = 20
  if (context().contractor) {
    const all = await inbox()
    const items = all.filter((item) => filter === 'notices' || stageOf(item) === filter)
    return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, pageSize }
  }
  return send('/events', 'GET', { filter, page, pageSize })
}
async function loadNotice(id, noticeId) {
  if (context().contractor) {
    const item = (await inbox()).find((row) => row.id === id)
    if (!item) throw new Error('当前单位未收到这张整改通知单')
    return item
  }
  if (!id) {
    const result = await send('/events', 'GET', { filter: 'notices', noticeId })
    if (result.total !== 1) throw new Error('未找到对应的整改通知单')
    id = result.items[0].id
  }
  const item = await send('/events/' + id)
  if (item.sourceKind !== 'notice' || (noticeId && item.sourceId !== noticeId)) {
    throw new Error('整改通知单与来源不一致')
  }
  return item
}

function noticeCell(item) {
  const stage = stageOf(item)
  const source = item.source || item
  const due = item.assignedAt ? '截止 ' + timeText(item.dueAt).slice(0, 10) : source.processingTime
  return {
    id: item.id, key: item.id, icon: 'fix', title: source.reason || '整改通知单',
    subtitle: [item.contractor || source.recipient, due].filter(Boolean).join(' · '),
    value: (item.overdue ? '逾期 · ' : '') + stages[stage],
    tone: item.overdue ? 'red' : stage === 'completed_notices' ? 'green' : '',
  }
}
async function submitAction(item, action, body) {
  if (action !== actionOf(item)) throw new Error('办理状态已变化，请返回详情核对')
  if (action === '回复整改') {
    const result = await send('/rectifications/' + item.id + '/reply', 'POST', body)
    if (!result.id) throw new Error('回复结果待核对')
    return
  }
  const review = action === '整改复查'
  const result = await send('/events/' + item.id + (review ? '/handle' : '/assign'), 'POST', body)
  if (result.id !== item.id || (review && result.status !== (body.passed ? 1 : 2))) {
    throw new Error('办理结果待核对')
  }
}
module.exports = { stages, stageOf, actionOf, checkAccess, taskCount, listNotices, loadNotice, noticeCell, submitAction }
