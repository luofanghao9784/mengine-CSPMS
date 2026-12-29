const { detailError, restore, display, trackScroll, pullDown } = require('../../lib/page-cache')
const { context, state, open, home } = require('../../lib/session')
const { timeText } = require('../../lib/site-photos')
const { noticeCell, stageOf, actionOf, checkAccess, loadNotice } = require('../../lib/rectifications')

function infoOf(item) {
  const source = item.source || item
  return [
    { label: '责任单位', value: item.contractor },
    { label: '整改期限', value: item.assignedAt && timeText(item.dueAt).slice(0, 10), overdue: item.overdue },
    { label: '发文对象', value: source.recipient },
    { label: '下发人', value: item.assignedBy },
    { label: '下发时间', value: item.assignedAt && timeText(item.assignedAt) },
  ].filter(field => field.value)
}

Page({
  onPageScroll: trackScroll,
  onPullDownRefresh: pullDown,
  data: { loading: true, action: '', rounds: [] },
  onLoad({ id, noticeId }) {
    this.project = state.project
    this.id = id
    this.noticeId = noticeId
    if (!checkAccess(this.project)) return
    this.viewKey = id ? 'event:' + id : 'notice:' + noticeId
    restore(this, this.viewKey)
  },
  onShow() {
    return this.retry()
  },
  onUnload() {
    this.project = null
  },
  async retry() {
    if (!checkAccess(this.project)) return
    if (!/^[0-9a-f-]{36}$/i.test(this.id || this.noticeId)) return home()
    if (this.fetching) return
    this.fetching = true
    if (!this.data.title) this.setData({ loading: true, error: '', action: '' })
    try {
      const item = await loadNotice(this.id, this.noticeId)
      if (this.project !== state.project) return
      this.item = item
      this.id = item.id
      this.noticeId = item.sourceId
      const ctx = context()
      const notice = noticeCell(item)
      const rounds = item.replies.map((reply, index) => ({
        id: reply.id, title: '第 ' + (item.replies.length - index) + ' 轮',
        content: reply.content, author: reply.author, repliedAt: timeText(reply.at),
        decision: reply.passed === null ? '' : (reply.passed ? '复查通过' : '复查未通过'),
        passed: reply.passed,
        review: reply.review, reviewer: reply.reviewer,
        reviewedAt: reply.reviewedAt && timeText(reply.reviewedAt),
      }))
      display(this, this.viewKey, {
        steps: ['下发', '回复', '复查', '完成'],
        stage: ['dispatch', 'waiting', 'review', 'completed_notices'].indexOf(stageOf(item)),
        stale: '', title: notice.title, status: notice.value, tone: notice.tone || 'amber',
        project: ctx.project, fields: infoOf(item), instruction: (item.source || item).content || '',
        canOpenRecord: !!(ctx.canView && item.recordId && !ctx.contractor),
        rounds, action: actionOf(item),
      })
    } catch (error) {
      if (this.project !== state.project) return
      detailError(this, error)
      if (error.status === 403) return home()
    } finally {
      this.fetching = false
    }
  },
  record() {
    if (this.fetching || this.data.stale || !this.item || !this.data.canOpenRecord) return
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous && previous.route === 'pages/record/record' && previous.id === this.item.recordId) {
      return wx.navigateBack()
    }
    open('record', { id: this.item.recordId, notice: this.noticeId })
  },
  handle() {
    if (this.fetching || this.data.stale || !this.item || !this.data.action || !checkAccess(this.project)) return
    open('rectify', { id: this.id })
  },
})
