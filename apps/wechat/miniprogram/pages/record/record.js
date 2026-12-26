const { recordChanged, detailError, restore, display, trackScroll, pullDown } = require('../../lib/page-cache')
const { documents } = require('../../lib/documents')
const { canContinue, downloadAttachment, previewAttachment } = require('../../lib/record-editor')
const { backWithMessage, context, guard, home, open, projectRequest, state, toast } = require('../../lib/session')
const { labels } = require('../../lib/records')
const { recordGroupLabel, findRecordSubType, recordUploadFields } = require('../../lib/catalog')
const { sections, valuesFromRecord } = require('../../lib/fields')

function detailField(field) {
  const { id, label, display, type } = field
  const paragraph = type === 'textarea' || id === 'reason' || id === 'content'
  const longText = (!type || type === 'text' || type === 'hazard') && (display.length > 12 || display.includes('\n'))
  return {
    id, key: field.key || id, label, display,
    multiline: type === 'check' || (display !== '—' && (paragraph || longText)),
    tone: type === 'check' && field.value ? field.options[field.selected].tone : '',
  }
}

function detailBlocks(row, form) {
  if (!form) return []
  const { values, tables } = valuesFromRecord(row, form)
  const blocks = []
  let table
  for (const block of sections({ groupCode: row.groupCode, typeCode: row.subType, values, tables })) {
    // 表头后紧跟该表的明细行，详情里每张表只显示一次标题。
    if (block.type === 'table') {
      table = {
        id: block.id, label: block.label, rows: [],
        quantities: block.id === 'labor' || block.id === 'machines',
      }
      if (block.count) blocks.push(table)
      continue
    }
    const entry = { id: block.id, fields: block.fields.map(detailField) }
    if (block.table) table.rows.push(entry)
    else blocks.push({ id: block.id, label: block.label || '记录内容', rows: [entry] })
  }
  return blocks
}

// 同一附件栏里可能同时有现场照片和文档，按文件分别展示。
function attachmentSlot(code, label, attachments, imageOnly = false) {
  const images = []
  const files = []
  for (const file of attachments || []) {
    if (imageOnly || /\.(jpe?g|png)$/i.test(file.fileName)) {
      images.push(file)
    } else {
      files.push({ ...file, previewable: /\.(pdf|docx?)$/i.test(file.fileName) })
    }
  }
  return { code, label, images, files }
}

Page({
  onPageScroll: trackScroll,
  onPullDownRefresh: pullDown,
  data: {
    loading: true, previews: {},
    statusTones: { 已通过: 'green', 待审批: 'amber', 已退回: 'red', 未通过: 'red' },
  },
  onLoad({ id, notice }) {
    this.notice = notice
    if (!guard()) return
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return home()
    this.id = id
    this.project = state.project
    this.session = state.session
    this.previewing = new Set()
    this.viewKey = 'record:' + id
    if (restore(this, this.viewKey)) {
      this.setData(context())
      wx.setNavigationBarTitle({ title: this.data.title })
      this.photoGroups = [...this.data.slots, ...this.data.documents].map(group => group.images).filter(images => images && images.length)
    }
    return this.retry()
  },
  onShow() {
    if (this.id && (this.data.title || this.data.error)) return this.retry()
  },
  onUnload() {
    if (state.savedMessage && state.savedMessage.id === this.id) state.savedMessage = null
    this.project = null
  },
  rectification(e) {
    if (!context().canViewEvents || this.fetching || this.data.stale || this.data.loading || this.data.error) return
    const noticeId = e.currentTarget.dataset.id
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous && previous.route === 'pages/event/event' && previous.noticeId === noticeId) {
      return wx.navigateBack()
    }
    open('event', { noticeId })
  },
  logs() {
    if (context().canReview) open('log', { id: this.id })
  },
  canAct() {
    return this.project === state.project && this.session === state.session &&
      !this.fetching && !this.data.deleting && !this.data.stale && !this.data.error && !this.data.loading
  },
  confirmDelete() {
    if (!this.canAct() || !this.data.deletable) return
    this.selectComponent('#feedback').confirm({
      title: '删除这条记录？',
      content: this.data.recordDate + ' 的「' + this.data.title + '」及其附件将一并删除，无法恢复。',
      danger: true, confirmText: '确认删除',
      success: ({ confirm }) => {
        if (confirm) this.deleteRecord()
      },
    })
  },
  async deleteRecord() {
    if (!this.canAct() || !this.data.deletable || !context().canUpdate) return
    this.setData({ deleting: true })
    try {
      await projectRequest('/records/batch-delete', 'POST', { ids: [this.id] })
      recordChanged(this.id)
      backWithMessage(this, '已删除每日记录')
    } catch (error) {
      if (this.project !== state.project || this.session !== state.session) return
      this.setData({ deleting: false })
      toast.error(error.message, { source: this })
      await this.retry()
    }
  },
  handle(e) {
    if (!this.canAct()) return
    const { action, form } = e.currentTarget.dataset
    if (action === 'void' ? !this.data.voidable : !context().canDecide) return
    open('handle', { action, formId: form || undefined })
  },
  edit() {
    if (this.data.editable && this.canAct()) open('edit', { id: this.id })
  },
  preview(e) {
    const { id, name } = e.currentTarget.dataset
    previewAttachment(id, name)
  },
  async loadPhoto(id) {
    if (this.previewing.has(id)) return
    this.previewing.add(id)
    let path
    try {
      path = await downloadAttachment(id)
    } catch (error) {
      if (error.status === 401) return
      if (this.project === state.project && this.session === state.session && this.data.previews[id] === 'failed') {
        toast.error(error.message, { source: this })
      }
      path = 'failed'
    } finally {
      this.previewing.delete(id)
    }
    if (this.project === state.project && this.session === state.session && this.photoGroups.some(group => group.some(file => file.id === id))) {
      this.setData({ [`previews.${id}`]: path })
      if (this.view && path !== 'failed') this.view.data.previews[id] = path
    }
  },
  photoFailed(e) {
    const { id, src } = e.currentTarget.dataset
    this.invalidatePhoto(id, src)
  },
  invalidatePhoto(id, src) {
    if (this.project !== state.project || this.session !== state.session) return
    if (this.data.previews[id] !== src) return
    if (this.view) delete this.view.data.previews[id]
    this.setData({ [`previews.${id}`]: 'failed' })
  },
  previewPhoto(e) {
    if (this.project !== state.project || this.session !== state.session) return
    const { id } = e.currentTarget.dataset
    const { previews } = this.data
    const images = this.photoGroups.find(group => group.some(image => image.id === id))
    if (!images) return
    const current = previews[id]
    if (!current || current === 'failed') return this.loadPhoto(id)
    const urls = images.map(file => previews[file.id]).filter(path => path && path !== 'failed')
    wx.previewImage({ current, urls, fail: () => {
      this.invalidatePhoto(id, current)
      toast.error('图片预览失败，请重试', { source: this })
    } })
  },
  async retry() {
    if (this.fetching || this.data.deleting || this.project !== state.project || this.session !== state.session || !guard()) return
    this.fetching = true
    // 从照片、审批记录等页面返回时保留详情及滚动位置，核对新版本前不允许写入。
    if (!this.data.title || this.data.error) this.setData({ loading: true, error: '' })
    try {
      const row = await projectRequest('/records/' + this.id)
      if (this.project !== state.project || this.session !== state.session) return
      if (row.status === 'draft' && !row.createdByMe) throw new Error('仅展示本人草稿')
      const form = findRecordSubType(row.groupCode, row.subType)
      const slots = [
        attachmentSlot('files', '附件', row.files),
        attachmentSlot('images', '记录图片', row.images, true),
      ]
      for (const [code, files] of Object.entries(row.formUploads || {})) {
        const field = form && recordUploadFields(form).find((item) => item.code === code)
        slots.push(attachmentSlot(code, field ? field.label : '表单附件', files, field && field.kind === 'image'))
      }
      this.version = row.updatedAt
      const docs = documents(row).map(doc => ({ ...doc, fields: doc.fields.map(detailField) }))
      const title = form ? form.label : '每日记录'
      wx.setNavigationBarTitle({ title })
      this.photoGroups = [...slots, ...docs].map(group => group.images).filter(images => images && images.length)
      const previews = {}
      for (const images of this.photoGroups) {
        for (const { id } of images) {
          const path = this.data.previews[id]
          if (path && path !== 'failed') previews[id] = path
        }
      }
      const ctx = context()
      this.setData(ctx)
      const canRemove = ctx.canUpdate && (row.createdByMe || state.access.permissions.includes('project.record.update_any'))
      const unapproved = ['draft', 'submitted', 'returned'].includes(row.status)
      const protectedForm = row.hasApprovedForm || docs.some(doc => doc.status === '已通过')
      display(this, this.viewKey, {
        previews, stale: '', documents: docs, reviewable: ctx.canDecide && row.status === 'submitted',
        deletable: canRemove && unapproved && !protectedForm,
        protectedForm: canRemove && unapproved && protectedForm,
        voidable: row.status === 'approved' && !row.pendingChange && ctx.canUpdate && (row.createdByMe || ctx.canDecide),
        voidPending: row.pendingChange === 'void',
        voidApplication: ctx.canDecide && row.status === 'approved' ? row.voidApplication || null : null,
        editable: canContinue(row), returned: row.status === 'returned',
        recordDate: row.recordDate, author: row.createdByName, title,
        status: labels[row.status] || '已作废', group: recordGroupLabel(row.groupCode),
        blocks: detailBlocks(row, form), summary: form ? '' : row.summary,
        slots: slots.filter(slot => slot.images.length || slot.files.length),
        reason: row.returnReason || '',
      })
      for (const images of this.photoGroups) {
        for (const image of images) {
          if (!this.data.previews[image.id]) this.loadPhoto(image.id)
        }
      }
      if (this.notice) {
        if (docs.some((doc) => doc.id === this.notice)) {
          const selector = '#doc-' + this.notice
          wx.nextTick(() => wx.pageScrollTo({ selector, duration: 0 }))
        } else toast('单据已变更，请核对最新记录', { source: this })
        this.notice = null
      }
      if (state.savedMessage && state.savedMessage.id === this.id) {
        toast.success(state.savedMessage.text, { source: this })
        state.savedMessage = null
      }
    } catch (error) {
      if (this.project !== state.project || this.session !== state.session) return
      detailError(this, error)
      if (error.status === 403) return home()
    } finally {
      this.fetching = false
      if (this.project && this.data.loading) this.setData({ loading: false })
    }
  },
})
