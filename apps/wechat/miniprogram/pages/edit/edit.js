const { voice } = require('./voice')
const { recordChanged } = require('../../lib/page-cache')
const { formScene } = require('../../lib/photo-scenes')
const { noticeFields, noticeValues, documentFields, units } = require('../../lib/documents')
const { addPhotos, downloadPhoto, timeText } = require('../../lib/site-photos')
const {
  findRecordSubType, recordGroupLabel, recordTailCapability,
  formatDate, parseChecklistValue, emptyChecklistValue,
} = require('../../lib/catalog')
const { context, state, guard, home, open, url, projectRequest, toast } = require('../../lib/session')
const { sections, missingFields, recordIssue } = require('../../lib/fields')
const {
  supported, canContinue, loadLocal, keepLocal, clearLocal, removeFile,
  editRow, contentOf, persist, confirmPending, downloadAttachment, previewAttachment, uploadGroups, saveFile,
} = require('../../lib/record-editor')

const photoName = /\.(jpe?g|png)$/i

Page({
  ...voice,
  data: { loading: true, error: '', busy: false, comparing: false, dirty: false, groups: [], contractors: [], missing: 0, problem: null, previews: {} },
  async onLoad(params) {
    if (!guard()) return
    this.voiceAnswered = new Set()
    this.references = {}
    this.previewing = new Set()
    this.params = params
    this.removed = []
    this.project = state.project
    this.session = state.session
    return this.retry()
  },
  onHide() {
    this.cancelVoice()
  },
  onUnload() {
    this.cancelVoice()
    this.voiceLast = undefined
    this.project = null
  },
  async retry() {
    const { group, kind, id, local } = this.params
    if (this.project !== state.project) return home()
    this.setData({ loading: true, error: '' })
    try {
      const cached = (local || id) && loadLocal(local || id)
      if (cached) {
        if (!supported(cached.groupCode, cached.typeCode)) return home()
        this.row = cached
        this.setData({ local: true })
      } else if (id && /^[0-9a-f-]{36}$/i.test(id)) {
        const record = await projectRequest('/records/' + id)
        if (this.project !== state.project || this.session !== state.session) return
        if (!canContinue(record)) return home()
        this.row = editRow(record.groupCode, record.subType, record)
      } else {
        if (local || id) return home()
        if (!guard(true)) return
        if (!supported(group, kind)) return home()
        this.row = editRow(group, kind)
      }
      const row = this.row
      if (row.id ? !context().canUpdate : !context().canCreate) return home()
      this.form = findRecordSubType(row.groupCode, row.typeCode)
      const returned = row.status === 'returned'
      wx.setNavigationBarTitle({ title: (row.id ? '编辑' : '新增') + this.form.label })
      this.setData({
        ...context(), groupLabel: recordGroupLabel(row.groupCode), kind: this.form.label,
        voiceAllowed: row.id ? context().canUpdate : context().canCreate,
        allowNotice: recordTailCapability(this.form).noticeForm, noticeFields,
        returned, reason: row.reason || '', pending: !!row.pending, conflict: !!row.conflict,
      })
      // 先呈现已有字段，选项核对完成前保持只读，不覆盖用户正在编辑的内容。
      const options = Promise.all([this.loadOptions(), this.loadUnits()])
      if (this.data.loadingOptions || row.notice) {
        this.render()
        this.setData({ loading: false, busy: true })
      }
      await options
      if (this.project !== state.project || this.session !== state.session) return
      this.setData({ busy: false })
      this.render()
      if (!cached && !id && this.params.camera) {
        const pages = getCurrentPages()
        const camera = pages[pages.length - 2]
        if (!camera || !camera.transfer || camera.project !== this.project) return home()
        this.acceptPhotos(camera.transfer, true)
        // 照片先随新表单持久化，成功后才能移除原拍摄组。
        try {
          await this.snapshot()
          if (this.project === state.project && this.session === state.session) camera.finishGroup()
        } catch (error) {
          this.setData({ note: error.message + '，请在离开前完成保存。' })
        }
      }
    } catch (error) {
      if (this.project === state.project && error.status !== 401) this.setData({ error: error.message })
    } finally {
      if (this.project === state.project) this.setData({ loading: false, busy: false })
    }
  },
  async loadUnits() {
    if (!this.row.notice || this.row.noticeLocked || this.data.units) return
    try {
      this.setData({ units: await units() })
    } catch (error) {
      if (error.status !== 401) toast('单位列表加载失败，可手动填写', { source: this })
    }
  },
  toggleNotice(e) {
    if (this.data.busy || this.row.pending || this.row.noticeLocked || this.data.comparing) return
    const apply = () => {
      if (e.detail.value) {
        this.row.notice = { ...noticeValues({}), processingTime: this.row.date }
        this.autoNoticeDate = true
      } else {
        this.row.notice = null
        for (const file of this.row.uploads) {
          if (file.code === 'notice' && file.saved) this.removed.push(file.path)
        }
        this.row.uploads = this.row.uploads.filter((file) => file.code !== 'notice')
      }
      this.row.noticeChanged = true
      this.changed()
      this.render()
      return this.loadUnits()
    }
    if (e.detail.value) return apply()
    this.selectComponent('#feedback').confirm({
      title: '取消拟通知单？', confirmText: '取消拟单', cancelText: '继续填写', danger: true, content: '保存到项目后将移除这张待审批的通知单及图片。',
      success: ({ confirm }) => {
        if (confirm) apply()
        else this.setData({ notice: this.row.notice })
      },
    })
  },
  noticeInput(e) {
    if (this.data.busy || this.row.pending || this.row.noticeLocked || this.data.comparing) return
    const { key, unit } = e.currentTarget.dataset
    if (key === 'processingTime') this.autoNoticeDate = false
    this.row.notice[key] = unit ? this.data.units[e.detail.value] : e.detail.value
    this.row.noticeChanged = true
    this.changed()
    if (unit || key === 'processingTime' || typeof e.detail.value === 'boolean') this.setData({ notice: this.row.notice })
    this.updateMissing()
  },
  camera(e) {
    if (this.data.busy || this.row.pending || this.data.comparing || !guard(true)) return
    const field = e.currentTarget.dataset.code
    const meeting = this.row.values.meetingAt
    if (meeting && meeting.endsWith('T')) {
      return this.showProblem({ key: 'meetingAt', message: '请先选好会议时间，再拍摄水印照片' })
    }
    const group = this.data.groups.find(item => item.code === field)
    if (group && group.camera && group.remaining > 0) open('photo', { field })
  },
  acceptPhotos(batch, creating = false) {
    if (this.project !== state.project || this.row.pending || this.data.busy || this.data.comparing) {
      throw new Error('当前不可选入照片')
    }
    addPhotos(this.row, batch, this.data.groups)
    if (creating) {
      this.row.date = batch.date
      this.row.values.recordDate = batch.date
      this.changed()
      this.render()
    } else {
      this.sitePhotoAdded = true
    }
  },
  onShow() {
    if (!this.sitePhotoAdded) return
    this.sitePhotoAdded = false
    this.changed()
    this.render()
  },
  async loadOptions() {
    const hazard = this.form.fields.some((field) => field.type === 'hazard')
    const contracts = this.form.fields.some((field) => field.id === 'contractFileId')
    if ((!hazard && !contracts) || this.data.loadingOptions) return
    this.setData({ referenceError: '', referenceEmpty: false, loadingOptions: true })
    try {
      if (hazard) {
        const result = await projectRequest('/daily-records/hazard-options')
        this.references.hazardId = result.items.map(({ id, label }) => ({ value: id, label }))
        if (!result.items.length) {
          this.setData({ referenceEmpty: true, referenceError: '暂无未销项的危大工程，请先在电脑端登记' })
        }
        try {
          const contractors = await projectRequest('/daily-records/contractor-options')
          this.setData({ contractors: contractors.items })
        } catch (error) {
          if (error.status !== 401) toast('施工单位列表加载失败，可手动填写', { source: this })
        }
      } else {
        const options = []
        for (let page = 1; ; page++) {
          const result = await projectRequest('/archive/files', 'GET', { folder: 'f17', page, pageSize: 50 })
          for (const file of result.items) {
            if (file.publication === 'internal' || file.publication === 'public') {
              const image = file.extension ? /^(jpe?g|png)$/i.test(file.extension) : photoName.test(file.fileName)
              const label = [image ? '合同图片' : file.fileName, timeText(file.uploadedAt)].join(' · ')
              options.push({ value: file.id, label, image })
            }
          }
          if (!result.items.length || page * 50 >= result.total) break
        }
        this.references.contractFileId = options
      }
    } catch (error) {
      if (error.status !== 401) this.setData({ referenceError: error.message })
    } finally {
      this.setData({ loadingOptions: false })
      this.render()
    }
  },
  render() {
    const blocks = sections(this.row, this.references)
    this.controls = {}
    for (const block of blocks) {
      for (const field of block.fields || []) this.controls[field.key] = field
    }
    // 合同来自项目档案，只预览已关联的那一份，不计入本条记录附件。
    const contract = this.controls.contractFileId
    const selected = contract && contract.options[contract.selected]
    const contractPhoto = selected && selected.image ? {
      code: 'contractFileId', label: '合同图片', photos: [{ id: selected.value, source: 'archive' }],
    } : null
    const groups = uploadGroups(this.row).map(({ existing, added, ...group }) => {
      group.camera = this.data.canCreate && !!formScene(this.row, group.code)
      group.photos = []
      group.documents = []
      // 普通附件也可能是照片。仅对显示内容分组，保存仍按原来的栏目和顺序。
      for (const file of existing) {
        if (group.image || photoName.test(file.fileName)) {
          group.photos.push({ id: file.id, source: 'record' })
        } else {
          group.documents.push(file)
        }
      }
      for (const file of added) {
        if (group.image || file.siteId || photoName.test(file.name)) {
          group.photos.push({
            id: file.siteId || file.path, path: file.path, local: file.siteId ? '' : file.path,
          })
        } else {
          group.documents.push({
            id: file.path, path: file.path, fileName: file.name, previewable: /\.(pdf|docx?)$/i.test(file.name),
          })
        }
      }
      return group
    })
    // 记录图片紧跟正文，通知单图片紧跟通知单，其余附件保留目录顺序。
    const priority = { images: -1, notice: 1 }
    groups.sort((a, b) => (priority[a.code] || 0) - (priority[b.code] || 0))
    this.setData({
      blocks, date: this.row.date, groups, contractPhoto, missing: missingFields(this.row, blocks).length,
      notice: this.row.notice || null, noticeLocked: !!this.row.noticeLocked,
    })
    const photoGroups = contractPhoto ? [...groups, contractPhoto] : groups
    for (const group of photoGroups) {
      for (const photo of group.photos) {
        if (!photo.local && !this.data.previews[photo.id]) this.loadPreview(photo)
      }
    }
  },
  async loadPreview({ id, source }) {
    if (this.previewing.has(id)) return
    this.previewing.add(id)
    let path
    try {
      path = source ? await downloadAttachment(id, source) : await downloadPhoto(id)
    } catch (error) {
      if (error.status === 401) return
      if (this.project === state.project && this.session === state.session && this.data.previews[id] === 'failed') {
        toast.error(error.message, { source: this })
      }
      path = 'failed'
    } finally {
      this.previewing.delete(id)
    }
    if (this.project === state.project && this.session === state.session) {
      this.setData({ previews: { ...this.data.previews, [id]: path } })
    }
  },
  photoFailed(e) {
    if (this.project !== state.project || this.session !== state.session) return
    const { id, src } = e.currentTarget.dataset
    if (src !== (this.data.previews[id] || id)) return
    this.setData({ previews: { ...this.data.previews, [id]: 'failed' } })
  },
  updateMissing() {
    const missing = missingFields(this.row, this.data.blocks).length
    if (this.data.missing !== missing) this.setData({ missing })
  },
  showSaveError(message) {
    this.setData({ error: message, problem: null, note: '' }, () => {
      toast.ifHidden(this, '#save-feedback', 'error', toast.error)
    })
  },
  showProblem(problem) {
    if (!problem) return
    if (!problem.key) {
      this.showSaveError(problem.message)
      return
    }
    this.setData({ problem, error: '', note: '' }, () => {
      wx.pageScrollTo({ selector: '#field-' + problem.key, offsetTop: -12, duration: 0 })
    })
  },
  nextMissing() {
    if (this.data.busy || this.row.pending || this.data.comparing) return
    this.showProblem(missingFields(this.row, this.data.blocks)[0])
  },
  changed() {
    if (!this.data.dirty) {
      wx.enableAlertBeforeUnload({ message: '修改尚未保存，确定返回吗？' })
      this.setData({ dirty: true })
    }
    if (this.data.error || this.data.note || this.data.problem) this.setData({ error: '', note: '', problem: null })
  },
  changeDate(e) {
    if (this.row.pending || this.data.busy || this.data.comparing || e.detail.value === this.row.date) return
    this.cancelVoice()
    this.voiceLast = undefined
    this.changed()
    this.setRecordDate(e.detail.value)
  },
  setRecordDate(date) {
    if (this.row.notice && !this.row.noticeLocked && this.autoNoticeDate) {
      this.row.notice.processingTime = date
      this.setData({ notice: this.row.notice })
    }
    this.row.date = date
    this.row.values.recordDate = date
    this.setData({ date })
  },
  update(e) {
    if (this.row.pending || this.data.busy || this.data.comparing) return
    const { key, mode, choice } = e.currentTarget.dataset
    const f = this.controls[key]
    let value = e.detail.value
    if (!f) return
    if (mode === 'option') {
      value = f.options[choice].value
      if (f.type === 'check' && value === f.value) value = ''
    }
    if (mode === 'contractor') value = this.data.contractors[value]
    if (mode === 'picker') value = f.options[value].value
    if (mode === 'switch') value = value ? formatDate(new Date(Date.now() + 86400000)) + 'T09:00' : ''
    if (mode === 'date' && f.type === 'datetime') value = value + 'T' + f.time
    if (mode === 'time') value = f.date + 'T' + value
    if (mode === 'clear') value = ''
    if (mode && mode !== 'contractor' && f.value === value) return
    const switchingMaterial = key === 'category' && this.row.groupCode === 'material_inspection'
    const conflicts = (switchingMaterial && this.row.uploads.some(file => file.material && file.material !== value)) ||
      (key === 'hazardId' && this.row.uploads.some(file => file.hazardId && file.hazardId !== value))
    if (conflicts) {
      const field = switchingMaterial ? '报验类别' : '危大工程'
      return this.showProblem({ key, message: '请先移除本次带入的水印照片，再更换' + field })
    }
    if (key === 'conclusion' && value === 'approved' && this.row.values.rejectReason) {
      this.selectComponent('#feedback').confirm({
        title: '改为同意进场？', content: '将清空已填写的不同意原因。', confirmText: '确认修改',
        success: ({ confirm }) => {
          if (!confirm) return this.render()
          this.row.values.conclusion = value
          this.row.values.rejectReason = ''
          this.changed()
          this.render()
        },
      })
      return
    }
    this.changed()
    if (f.type === 'check') {
      const field = this.form.fields.find((item) => item.id === f.parent)
      const answers = parseChecklistValue(this.row.values[f.parent], field.items)
      this.voiceAnswered.add(f.parent + '-' + f.index)
      answers[f.index] = value || null
      this.row.values[f.parent] = JSON.stringify(answers)
    } else if (f.parent) {
      if (f.id === 'result' || f.id === 'validUntil') this.voiceAnswered.add(key)
      this.row.tables[f.parent][f.index][f.id] = value
    } else {
      this.voiceAnswered.add(f.id)
      this.row.values[f.id] = value
    }
    if (f.type === 'hazard') this.row.values.hazardLabel = f.options[e.detail.value].label
    if (mode) this.render()
    else this.updateMissing()
  },
  addRow(e) {
    if (this.row.pending || this.data.busy || this.data.comparing) return
    const { id } = e.currentTarget.dataset
    const field = this.form.fields.find((item) => item.id === id)
    if (this.row.tables[id].length >= (field.maxRows || 20)) return
    this.changed()
    const index = this.row.tables[id].push({}) - 1
    this.render()
    wx.nextTick(() => wx.pageScrollTo({ selector: '#field-' + id + '-' + index, offsetTop: -12, duration: 0 }))
  },
  removeRow(e) {
    if (this.row.pending || this.data.busy || this.data.comparing) return
    const { id, index } = e.currentTarget.dataset
    this.selectComponent('#feedback').confirm({
      title: '移除第 ' + (Number(index) + 1) + ' 行？',
      danger: true, confirmText: '移除',
      success: (result) => {
        if (!result.confirm) return
        this.changed()
        this.row.tables[id].splice(index, 1)
        this.render()
      },
    })
  },
  clearChecks(e) {
    if (this.row.pending || this.data.busy || this.data.comparing) return
    const field = this.form.fields.find((item) => item.id === e.currentTarget.dataset.id)
    this.selectComponent('#feedback').confirm({
      title: '清空检查结果？',
      danger: true, confirmText: '清空',
      success: (result) => {
        if (!result.confirm) return
        this.changed()
        this.row.values[field.id] = emptyChecklistValue(field.items)
        this.render()
      },
    })
  },
  chooseUpload(e) {
    if (this.data.busy || this.row.pending || this.data.comparing) return
    const group = this.data.groups.find((item) => item.code === e.currentTarget.dataset.code)
    if (!group || group.remaining < 1) return
    if (group.code === 'images') return this.camera(e)
    const fail = ({ errMsg }) => {
      if (!errMsg.includes('cancel')) toast.error('无法选择附件，请检查微信权限', { source: this })
    }
    if (group.image) {
      wx.chooseMedia({
        count: group.remaining, mediaType: ['image'], sourceType: ['camera', 'album'], sizeType: ['compressed'],
        success: ({ tempFiles }) => this.appendFiles(group, tempFiles), fail,
      })
    } else {
      wx.chooseMessageFile({
        count: group.remaining, type: 'file', extension: ['rar', 'zip', 'doc', 'docx', 'pdf', 'jpg', 'jpeg'],
        success: ({ tempFiles }) => this.appendFiles(group, tempFiles), fail,
      })
    }
  },
  appendFiles(group, files) {
    for (const file of files) {
      const path = file.tempFilePath || file.path
      if (this.row.uploads.some((item) => item.path === path)) continue
      const extension = /\.png$/i.test(path) ? '.png' : '.jpg'
      const name = group.image
        ? '照片 ' + timeText(new Date().toISOString()).replace(':', '时') + '分 第' + (this.row.uploads.length + 1) + '张' + extension
        : file.name.replace(/[\\/]/g, '_')
      this.row.uploads.push({ code: group.code, name, path, saved: false })
    }
    this.changed()
    this.render()
  },
  preview(e) {
    if (this.project !== state.project || this.session !== state.session) return
    const { id, name, code, path } = e.currentTarget.dataset
    if (!code) return previewAttachment(id, name, path)
    const group = code === 'contractFileId'
      ? this.data.contractPhoto
      : this.data.groups.find(item => item.code === code)
    const photo = group && group.photos.find(item => item.id === id)
    if (!photo) return
    const { previews } = this.data
    const current = photo.local || previews[id]
    if (!current || current === 'failed') return this.loadPreview(photo)
    if (photo.local && previews[id] === 'failed') {
      this.setData({ previews: { ...previews, [id]: '' } })
    }
    const urls = group.photos.map(item => item.local || previews[item.id]).filter(src => src && src !== 'failed')
    wx.previewImage({ current, urls, fail: () => {
      if (this.project !== state.project || this.session !== state.session) return
      if (current === (photo.local || this.data.previews[id])) {
        this.setData({ previews: { ...this.data.previews, [id]: 'failed' } })
      }
      toast.error('图片预览失败，请重试', { source: this })
    } })
  },
  removeUpload(e) {
    if (this.data.busy || this.row.pending || this.data.comparing) return
    const index = this.row.uploads.findIndex((file) => file.path === e.currentTarget.dataset.path)
    if (index < 0) return
    const [file] = this.row.uploads.splice(index, 1)
    if (file.saved && !file.siteId) this.removed.push(file.path)
    this.changed()
    this.render()
  },
  async snapshot() {
    let pathsChanged = false
    try {
      for (const file of this.row.uploads) {
        if (file.saved) continue
        await saveFile(file)
        pathsChanged = true
      }
    } finally {
      // 即使后续文件保存失败，前面已复制的附件也要能预览和移除。
      if (pathsChanged && this.project === state.project && this.session === state.session) this.render()
    }
    if (this.project !== state.project || this.session !== state.session) return
    keepLocal(this.row)
    this.removed.forEach(removeFile)
    this.removed = []
    wx.disableAlertBeforeUnload()
    this.setData({ local: true, dirty: false })
  },
  discard() {
    if (this.row.pending || this.data.busy || this.voiceRun) return
    this.selectComponent('#feedback').confirm({
      title: '删除本机暂存？',
      content: '项目内的记录和附件将保留。',
      danger: true, confirmText: '删除',
      success: ({ confirm }) => {
        if (!confirm) return
        clearLocal(this.row)
        this.removed.forEach(removeFile)
        wx.disableAlertBeforeUnload()
        home()
      },
    })
  },
  async save(e) {
    const row = this.row
    if (this.data.busy || this.voiceRun || this.project !== state.project) return
    if (row.id ? !context().canUpdate : !context().canCreate) return home()
    const action = e.currentTarget.dataset.action
    let issue
    if (!row.pending) {
      issue = missingFields(row, this.data.blocks)[0] || recordIssue(this.form, contentOf(row))
      if (!issue && row.values.hazardId && this.references.hazardId &&
          !this.references.hazardId.some(item => item.value === row.values.hazardId)) {
        issue = { key: 'hazardId', message: '原危大工程已不可用，请重新选择' }
      }
      if (!issue && row.values.contractFileId && this.references.contractFileId &&
          !this.references.contractFileId.some(item => item.value === row.values.contractFileId)) {
        issue = { key: 'contractFileId', message: '原合同已不可用，请更换合同或取消关联' }
      }
      if (action === 'submit' && issue) return this.showProblem(issue)
    }
    if (row.conflict && action !== 'draft') return
    const current = () => this.project === state.project && this.session === state.session
    this.setData({ busy: true, error: '', note: '', problem: null, progress: row.pending ? '正在核对' : '正在保存' })
    const progress = (title) => {
      if (current()) this.setData({ progress: title })
    }
    let saved
    let failure
    try {
      if (row.pending) {
        saved = await confirmPending(row)
        if (!current()) return
        if (!saved) failure = '项目中尚未查到本次保存，请核对后重新操作'
      } else {
        await this.snapshot()
        if (!current()) return
        const onlyLocal = action === 'draft' && (issue || row.status === 'returned' || row.conflict)
        const offline = !onlyLocal && await new Promise((resolve) => {
          wx.getNetworkType({
            success: ({ networkType }) => resolve(networkType === 'none'),
            fail: () => resolve(false),
          })
        })
        if (!current()) return
        if (offline) {
          const note = action === 'submit' ? '当前离线，联网后请重新提交' : '当前离线，联网后请重新暂存到项目'
          this.setData({ note }, () => {
            toast.ifHidden(this, '#save-feedback', 'note', description => toast.success('已存本机', { description }))
          })
        } else if (onlyLocal) {
          toast.success('已存本机', { source: this, description: issue ? issue.message : '项目原单未变更' })
        } else {
          saved = await persist(row, action, progress)
        }
      }
      if (saved) {
        clearLocal(row)
        if (!current()) return
        recordChanged(saved.id)
        state.date = saved.recordDate
        let text = '已核对项目记录'
        if (saved.status === 'draft') text = '已暂存到项目'
        if (saved.status === 'submitted') text = '已提交审批'
        if (saved.status === 'approved') text = '记录已生效'
        state.savedMessage = { id: saved.id, text }
        wx.disableAlertBeforeUnload()
      }
    } catch (error) {
      if (!current() || error.status === 401) return
      if (error.status === 409 && row.id && !row.pending) {
        row.conflict = true
        keepLocal(row)
      }
      failure = row.pending ? '保存结果待核对，请联网后查询原单' : error.message
      if (row.conflict) failure = '原单已变更，本机修改已保留。请核对最新记录。'
    } finally {
      if (current()) this.setData({ busy: false, progress: '', pending: !!row.pending, conflict: !!row.conflict })
    }
    if (!saved) {
      this.render()
      if (failure) this.showSaveError(failure)
      return
    }
    // 从详情页继续填写时直接返回原页，由 onShow 回读最新状态。
    const pages = getCurrentPages()
    const previous = pages[pages.length - 2]
    if (previous && previous.route === 'pages/record/record' && previous.id === saved.id) {
      wx.navigateBack({ fail: () => toast('已保存，请返回详情查看') })
    } else {
      state.savedRecord = saved.id
      // 保留记录标签页和已浏览的列表，仍由首页打开刚保存的详情。
      wx.switchTab({ url: url('index'), fail: home })
    }
  },
  async compare() {
    if (this.data.busy || !this.row.id) return
    this.setData({ busy: true, error: '', note: '', problem: null })
    try {
      if (this.data.dirty) await this.snapshot()
      const latest = await projectRequest('/records/' + this.row.id)
      if (!canContinue(latest)) {
        this.showSaveError('原单已不能修改，请到记录详情核对。本机内容已保留。')
        return
      }
      const remote = editRow(latest.groupCode, latest.subType, latest)
      const changes = []
      const values = (row) => {
        const result = { recordDate: { label: '记录日期', display: row.date } }
        for (const block of sections(row, this.references)) {
          for (const field of block.fields || []) {
            const label = block.table ? block.label + ' · ' + field.label : field.label
            result[field.key] = { label, display: field.display }
          }
        }
        if (row.notice) {
          for (const field of documentFields(row.notice)) {
            result['notice-' + field.id] = { label: '通知单 · ' + field.label, display: field.display }
          }
        }
        return result
      }
      const localFields = values(this.row)
      const remoteFields = values(remote)
      for (const id of new Set([...Object.keys(localFields), ...Object.keys(remoteFields)])) {
        const a = localFields[id]
        const b = remoteFields[id]
        if (!a || !b || a.display !== b.display) {
          changes.push({ id, label: (a || b).label, local: a && a.display, remote: b && b.display })
        } else if (id === 'contractFileId' && this.row.values[id] !== remote.values[id]) {
          changes.push({ id, label: '关联合同不同', local: a.display, remote: b.display })
        }
      }
      this.latest = remote
      this.setData({ changes, comparing: true }, () => {
        wx.pageScrollTo({ selector: '#compare-record', duration: 0 })
      })
    } catch (error) {
      this.showSaveError(error.message)
    } finally {
      this.setData({ busy: false })
    }
  },
  useVersion(e) {
    const latest = this.latest
    if (!latest || !this.data.comparing || this.data.busy) return
    const local = e.currentTarget.dataset.local
    this.selectComponent('#feedback').confirm({
      confirmText: local ? '保留本机' : '重新读取', danger: !local,
      title: local ? '保留本机填写内容？' : '重新读取项目原单？',
      content: local ? '将沿用项目最新附件，确认后仍须手动保存。' : '将清除这份本机修改和未提交附件。',
      success: ({ confirm }) => {
        if (!confirm) return
        if (local) {
          latest.values = this.row.values
          latest.date = this.row.date
          latest.tables = this.row.tables
          if (this.row.noticeChanged && !latest.noticeLocked) {
            latest.notice = this.row.notice
            latest.noticeChanged = true
          }
          latest.uploads = this.row.uploads.filter((file) =>
            (file.code !== 'notice' || (latest.notice && !latest.noticeLocked)) &&
            !(latest.existing[file.code] || []).some((existing) => existing.id === file.id))
          try {
            keepLocal(latest)
          } catch (error) {
            this.setData({ error: error.message })
            return
          }
          for (const file of this.row.uploads) {
            if (file.saved && !file.siteId && !latest.uploads.includes(file)) removeFile(file.path)
          }
          if (latest.key !== this.row.key) wx.removeStorageSync(this.row.scope + this.row.key)
        } else {
          clearLocal(this.row)
          this.removed.forEach(removeFile)
          this.removed = []
          wx.disableAlertBeforeUnload()
          this.setData({ dirty: false })
        }
        this.autoNoticeDate = false
        this.row = latest
        this.latest = null
        this.setData({
          comparing: false, conflict: false, local, error: '', reason: latest.reason || '',
          returned: latest.status === 'returned', problem: null, note: '',
        })
        this.render()
      },
    })
  },
})
