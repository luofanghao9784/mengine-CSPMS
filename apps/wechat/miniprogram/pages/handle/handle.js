const { recordChanged } = require('../../lib/page-cache')
const { state, context, guard, home, projectRequest, toast, backWithMessage } = require('../../lib/session')

Page({
  data: { busy: false, reason: '', error: '' },
  onLoad({ action, formId }) {
    if (!guard() || !context().canDecide) return home()
    const pages = getCurrentPages()
    const page = pages[pages.length - 2]
    if (!page || page.route !== 'pages/record/record' || page.project !== state.project ||
        page.fetching || page.data.stale || page.data.error) return home()
    const doc = formId && page.data.documents.find((item) => item.id === formId)
    if (formId ? !doc || !doc.pending : !page.data.reviewable) return home()
    if (!['approve', 'return'].includes(action)) return home()
    this.project = state.project
    this.version = page.version
    this.recordId = page.id
    this.doc = doc
    const approve = action === 'approve'
    const title = doc ? doc.title : '每日记录'
    const button = approve ? '通过' + title : (doc ? '不通过' + title : '退回每日记录')
    wx.setNavigationBarTitle({ title: button })
    this.setData({
      title, button, approve, needReason: !doc && !approve,
      project: page.data.project, date: page.data.recordDate, author: page.data.author,
      summary: doc ? doc.fields.find((field) => field.id === 'reason').display : page.data.title,
      instruction: doc ? (doc.key === 'notice' && approve ? '通过后可单独下发整改。' : '') :
        (page.data.documents.some(item => item.pending) ? '关联单据需单独审批。' : ''),
    })
  },
  input(e) {
    if (!this.data.checked) this.setData({ reason: e.detail.value, errorField: '', error: '' })
  },
  back() {
    wx.navigateBack()
  },
  async submit() {
    if (this.data.busy || this.data.checked || !this.recordId) return
    if (this.project !== state.project || !context().canDecide || !guard()) return home()
    const { approve, needReason, reason } = this.data
    if (needReason && !reason.trim()) return this.setData({ errorField: 'reason', error: '请填写退回原因' })
    this.setData({ busy: true, errorField: '', error: '' })
    const id = this.recordId
    const expectedUpdatedAt = this.version
    try {
      if (this.doc) {
        const decision = approve ? 'approved' : 'rejected'
        const result = await projectRequest('/approvals/instant/' + this.doc.id + '/decision', 'POST', {
          decision, expectedUpdatedAt,
        })
        if (result.id !== this.doc.id || result.decision !== decision) throw new Error('单据结果待核对')
        this.eventId = result.eventId
        state.views.delete('notice:' + this.doc.id)
        if (result.eventId) state.views.delete('event:' + result.eventId)
      } else {
        const data = { targetType: 'daily_record', expectedStatus: 'submitted', expectedUpdatedAt }
        if (approve) {
          const result = await projectRequest('/approvals/approve', 'POST', { ...data, ids: [id] })
          if (result.approvedCount !== 1) throw new Error('审批结果待核对')
        } else {
          const result = await projectRequest('/approvals/return', 'POST', { ...data, id, reason: reason.trim() })
          if (result.id !== id || result.decision !== 'returned') throw new Error('退回结果待核对')
        }
      }
      recordChanged(this.recordId)
      this.setData({ checked: true })
      backWithMessage(this, approve ? '已通过' : this.doc ? '已驳回单据' : '已退回填报人')
    } catch (error) {
      if (error.status === 401) return
      const message = error.status && error.status < 500 ? error.message : '未收到完整回执，请返回详情核对结果'
      const checked = error.status !== 400 && error.status !== 422
      this.setData({ checked, error: message }, () => {
        toast.ifHidden(this, '.ly-notice', 'error', checked ? toast : toast.error)
      })
    } finally {
      this.setData({ busy: false })
    }
  },
})
