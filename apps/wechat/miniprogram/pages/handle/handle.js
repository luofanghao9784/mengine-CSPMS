const { recordChanged } = require('../../lib/page-cache')
const { state, context, guard, home, projectRequest, toast, backWithMessage } = require('../../lib/session')

Page({
  data: { busy: false, reason: '', error: '', reasonLabel: '退回原因', reasonHint: '请填写需要修改的内容' },
  onLoad({ action, formId }) {
    if (!guard()) return
    const pages = getCurrentPages()
    const page = pages[pages.length - 2]
    if (!page || page.route !== 'pages/record/record' || page.project !== state.project ||
        page.session !== state.session || !page.canAct()) return home()
    this.project = state.project
    this.session = state.session
    this.version = page.version
    this.recordId = page.id
    this.action = action
    if (['void', 'approveVoid', 'rejectVoid'].includes(action)) {
      const applying = action === 'void'
      const approve = action === 'approveVoid'
      const application = page.data.voidApplication
      if (formId || (applying ? !page.data.voidable || !context().canUpdate : !application || !context().canDecide)) {
        return home()
      }
      this.applicationId = application && application.id
      const button = applying ? '提交作废申请' : approve ? '确认作废' : '驳回作废申请'
      wx.setNavigationBarTitle({ title: applying ? '申请作废' : button })
      this.setData({
        title: '每日记录', project: page.data.project, date: page.data.recordDate, author: page.data.author,
        summary: page.data.title, button, approve, needReason: !approve, application,
        reasonLabel: applying ? '作废原因' : '驳回原因',
        reasonHint: applying ? '请说明为什么需要作废' : '请说明驳回原因',
        instruction: applying ? '总监审批通过前，记录和台账保持不变。' :
          approve ? '作废后保留原记录和审批历史，相关台账将同步更新。' : '驳回后原记录继续有效。',
      })
      return
    }
    if (!context().canDecide || !['approve', 'return'].includes(action)) return home()
    const doc = formId && page.data.documents.find((item) => item.id === formId)
    if (formId ? !doc || !doc.pending : !page.data.reviewable) return home()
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
    if (this.project !== state.project || this.session !== state.session || !guard()) return
    const applying = this.action === 'void'
    if (applying ? !context().canUpdate : !context().canDecide) return home()
    const { approve, needReason, reason } = this.data
    if (needReason && !reason.trim()) return this.setData({ errorField: 'reason', error: '请填写' + this.data.reasonLabel })
    this.setData({ busy: true, errorField: '', error: '' })
    const id = this.recordId
    const expectedUpdatedAt = this.version
    try {
      let message
      if (applying) {
        const result = await projectRequest('/payment-changes', 'POST', {
          recordId: id, updatedAt: expectedUpdatedAt, reason: reason.trim(), proposed: null,
        })
        if (!result.id) throw new Error('作废申请待核对')
        message = '作废申请已提交'
      } else if (this.applicationId) {
        const result = await projectRequest('/payment-changes/decision', 'POST', {
          id: this.applicationId, approve, note: reason.trim(),
        })
        if (!Number.isInteger(result.generated)) throw new Error('作废审批结果待核对')
        message = approve ? '记录已作废' : '已驳回作废申请'
      } else if (this.doc) {
        const decision = approve ? 'approved' : 'rejected'
        const result = await projectRequest('/approvals/instant/' + this.doc.id + '/decision', 'POST', {
          decision, expectedUpdatedAt,
        })
        if (result.id !== this.doc.id || result.decision !== decision) throw new Error('单据结果待核对')
        this.eventId = result.eventId
        message = approve ? '已通过' : '已驳回单据'
        state.views.delete('notice:' + this.doc.id)
        if (result.eventId) state.views.delete('event:' + result.eventId)
      } else {
        message = approve ? '已通过' : '已退回填报人'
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
      backWithMessage(this, message)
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
