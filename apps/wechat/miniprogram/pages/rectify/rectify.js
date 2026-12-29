const { state, home, toast, backWithMessage } = require('../../lib/session')
const { timeText } = require('../../lib/site-photos')
const { actionOf, checkAccess, submitAction } = require('../../lib/rectifications')

Page({
  data: {
    phrases: ['已按要求完成整改，请复查。', '已组织现场复核，具体情况如下。', '正在整改，预计完成时间为'],
    busy: false, checked: false, text: '', error: '', unitIndex: -1,
    decisions: ['通过', '不通过'], passed: null,
  },
  onLoad({ id }) {
    this.project = state.project
    if (!checkAccess(this.project)) return
    const pages = getCurrentPages()
    const page = pages[pages.length - 2]
    if (!page || page.route !== 'pages/event/event' || page.project !== this.project ||
        page.fetching || page.data.stale || !page.item || !page.data.action || page.id !== id || page.data.action !== actionOf(page.item)) return home()
    const item = this.item = page.item
    const action = page.data.action
    const source = item.source || item
    const pending = item.replies.find((reply) => reply.passed === null)
    this.replyId = pending && pending.id
    const assign = action === '下发整改'
    const review = action === '整改复查'
    if (review && !this.replyId) return home()
    const recipients = item.recipients || []
    const today = timeText(new Date().toISOString()).slice(0, 10)
    wx.setNavigationBarTitle({ title: action })
    this.setData({
      action, assign, review, project: page.data.project, summary: source.reason, instruction: source.content || '',
      recipients, today, deadline: '', lastReply: review ? pending.content : '',
      label: review ? '复查意见' : '整改说明',
      text: review ? item.draftConclusion || '' : '',
      unavailable: assign && !recipients.length,
    })
  },
  insertPhrase(e) {
    const phrase = this.data.phrases[e.currentTarget.dataset.index]
    if (!phrase || this.data.review || this.data.assign || this.data.busy || this.data.checked) return
    this.updateField('text', (this.data.text + phrase).slice(0, 2000))
  },
  updateField(field, value) {
    if (this.data.busy || this.data.checked) return
    const patch = { [field]: value }
    if (this.data.error && (!this.data.errorField || this.data.errorField === field)) {
      patch.errorField = ''
      patch.error = ''
    }
    this.setData(patch)
  },
  changeUnit(e) {
    this.updateField('unitIndex', Number(e.detail.value))
  },
  changeDate(e) {
    this.updateField('deadline', e.detail.value)
  },
  decision(e) {
    this.updateField('passed', Number(e.currentTarget.dataset.index) === 0)
  },
  input(e) {
    this.updateField('text', e.detail.value)
  },
  back() {
    wx.navigateBack()
  },
  async submit() {
    if (this.data.busy || this.data.checked || this.data.unavailable || !this.item) return
    if (!checkAccess(this.project)) return
    const { action, assign, review, label, text, unitIndex, deadline, recipients, passed } = this.data
    let body
    let confirmation
    if (assign) {
      const unit = recipients[unitIndex]
      if (!unit) return this.setData({ errorField: 'unitIndex', error: '请选择施工单位' })
      if (!deadline) return this.setData({ errorField: 'deadline', error: '请选择整改期限' })
      if (deadline < timeText(new Date().toISOString()).slice(0, 10)) {
        return this.setData({ errorField: 'deadline', error: '整改期限不能早于今天' })
      }
      body = { contractorId: unit.id, dueDate: deadline }
      confirmation = unit.name + ' · 截止 ' + deadline
    } else {
      if (review && passed === null) return this.setData({ errorField: 'passed', error: '请选择复查结论' })
      if (!text.trim()) return this.setData({ errorField: 'text', error: '请填写' + label })
      body = review
        ? { replyId: this.replyId, passed, conclusion: text.trim(), draft: false }
        : { content: text.trim() }
      confirmation = review ? (passed ? '复查通过后将完成整改。' : '复查未通过，施工单位需再次回复。') : text.trim()
    }
    let sent = false
    this.setData({ busy: true, errorField: '', error: '' })
    try {
      const result = await new Promise(resolve => this.selectComponent('#feedback').confirm({
        title: '确认' + action + '？', content: confirmation, confirmText: action, success: resolve,
      }))
      if (!result.confirm || !checkAccess(this.project)) return
      sent = true
      await submitAction(this.item, action, body)
      state.views.delete('event:' + this.item.id)
      state.views.delete('notice:' + this.item.sourceId)
      this.setData({ checked: true })
      backWithMessage(this, '已提交', () => toast('已提交，请返回详情核对'))
    } catch (error) {
      if (error.status === 401) return
      if (!sent) return this.setData({ error: '未能打开确认窗口，请重新操作' })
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
