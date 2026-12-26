const { noticeValues } = require('./documents')
const { apiBase } = require('./config')
const { context, state, projectRequest, loginPage, toast } = require('./session')
const {
  findRecordSubType, createEmptyValues, createEmptyTableRows, collectRecordContent,
  recordTailCapability, recordUploadFields,
} = require('./catalog')
const { valuesFromRecord } = require('./fields')

function supported(group, kind) {
  return !!findRecordSubType(group, kind)
}
function canContinue(record) {
  return supported(record.groupCode, record.subType) && context().canUpdate &&
    record.createdByMe && ['draft', 'returned'].includes(record.status)
}

// 本机副本不参与项目统计。同一份项目记录只保留一个未同步副本。
function prefix() {
  const { tenantId, projectId } = state.project
  return ['inspection', apiBase, state.me.user.id, tenantId, projectId, ''].join('|')
}
function localCopies() {
  const { canUpdate, canCreate } = context()
  if (!canUpdate && !canCreate) return []
  const start = prefix()
  return wx.getStorageInfoSync().keys.filter((key) => key.startsWith(start))
    .map((key) => wx.getStorageSync(key))
    .filter((row) => row && (row.id ? canUpdate : canCreate) && supported(row.groupCode, row.typeCode))
    .sort((a, b) => b.savedAt - a.savedAt)
}
function loadLocal(key) {
  const row = wx.getStorageSync(prefix() + key)
  if (!row || row.scope !== prefix() || row.key !== key) return null
  // 保留两类巡视在上一个版本存下的未提交照片。
  if (row.photos) {
    row.uploads = row.photos.map((file) => ({ ...file, code: 'images' }))
    row.existing = { images: row.images || [] }
    delete row.photos
    delete row.images
  }
  return row
}
function keepLocal(row) {
  if (!state.project || row.scope !== prefix()) throw new Error('当前项目已变更')
  row.savedAt = Date.now()
  try {
    wx.setStorageSync(row.scope + row.key, row)
  } catch {
    throw new Error('本机保存失败，请检查存储空间后重试')
  }
}
function removeFile(path) {
  const fs = wx.getFileSystemManager()
  const fail = () => toast.error('本机附件未能清理，请检查存储空间')
  if (path.startsWith(wx.env.USER_DATA_PATH + '/record-')) {
    fs.unlink({ filePath: path, success: () => fs.rmdir({ dirPath: path.slice(0, path.lastIndexOf('/')), fail }), fail })
  } else {
    fs.removeSavedFile({ filePath: path, fail })
  }
}
function clearLocal(row) {
  wx.removeStorageSync(row.scope + row.key)
  for (const file of row.uploads) {
    if (file.saved && !file.siteId) removeFile(file.path)
  }
}

// 请求号用于同一次新建在断网重发时去重，与登录凭证无关。
function requestId() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (mark) => {
    const digit = Math.floor(Math.random() * 16)
    return (mark === 'x' ? digit : 8 + digit % 4).toString(16)
  })
}
function editRow(group, kind, remote) {
  const date = remote ? remote.recordDate : state.date
  const form = findRecordSubType(group, kind)
  const fields = remote ? valuesFromRecord(remote, form) : {
    values: createEmptyValues(form, date), tables: createEmptyTableRows(form),
  }
  // 新记录的现场判断由填报人确认。草稿与退回单保留原答案。
  if (!remote) {
    for (const field of form.fields) {
      if (field.type === 'boolean' && field.defaultBoolean === true) fields.values[field.id] = ''
    }
  }
  fields.values.recordDate = date
  if (!remote && group === 'other' && kind === 'summary') fields.values.projectName = state.project.name
  return {
    scope: prefix(), key: remote ? remote.id : requestId(), id: remote ? remote.id : '',
    groupCode: group, typeCode: kind, date, ...fields, uploads: [],
    notice: remote && remote.notice ? remote.notice : null,
    noticeLocked: !!(remote && remote.notice && remote.notice.approvalStatus !== 'pending'),
    existing: remote ? {
      files: remote.files, images: remote.images, notice: remote.notice ? remote.notice.images : [], ...remote.formUploads,
    } : {},
    status: remote ? remote.status : '', reason: remote ? remote.returnReason : '',
    version: remote ? remote.updatedAt : '', formatting: remote && remote.formatting, pending: '',
  }
}

function contentOf(row) {
  return collectRecordContent(findRecordSubType(row.groupCode, row.typeCode), row.values, row.tables)
}

// 公共附件和表单附件使用不同的接口槽位。表单字段按电脑端定义逐一归档。
function uploadGroups(row) {
  const form = findRecordSubType(row.groupCode, row.typeCode)
  const tail = recordTailCapability(form)
  const groups = recordUploadFields(form).map((field) => ({
    code: field.code, label: field.label, slot: 'form_' + field.kind, max: field.max,
  }))
  if (tail.noticeForm && row.notice) {
    groups.push({ code: 'notice', label: '通知单图片', slot: 'notice_image', max: Infinity })
  }
  if (tail.files) groups.push({ code: 'files', label: '附件', slot: 'record_file', max: 3 })
  if (tail.images) groups.push({ code: 'images', label: '记录图片', slot: 'record_image', max: Infinity })
  return groups.map(({ code, label, slot, max }) => {
    const existing = row.existing[code] || []
    const added = row.uploads.filter((file) => file.code === code)
    const count = existing.length + added.length
    return {
      code, label, slot, count, added, image: slot.endsWith('_image'),
      existing: existing.map((file) => ({
        ...file, previewable: /\.(pdf|docx?|jpe?g|png)$/i.test(file.fileName),
      })),
      remaining: code === 'notice' && row.noticeLocked ? 0 : Math.min(9, max - count), limit: Number.isFinite(max) ? max : 0,
    }
  })
}

// 选择的临时文件在重启后会失效。按文件分目录保存，避免同名覆盖并保留后端校验的扩展名。
async function saveFile(file) {
  const fs = wx.getFileSystemManager()
  const directory = wx.env.USER_DATA_PATH + '/record-' + requestId()
  const path = directory + '/' + file.name
  fs.mkdirSync(directory)
  await new Promise((resolve, reject) => {
    fs.copyFile({
      srcPath: file.path, destPath: path, success: resolve,
      fail: () => {
        fs.rmdir({ dirPath: directory, fail: () => toast.error('请检查本机存储空间') })
        reject(new Error('附件未能保存到本机，请检查空间或移除该附件'))
      },
    })
  })
  file.saved = true
  file.path = path
}

async function persist(row, action, onProgress) {
  if (row.scope !== prefix()) throw new Error('当前项目已变更')
  const groups = uploadGroups(row)
  const data = { recordDate: row.date, content: contentOf(row), action }
  if (row.id) {
    data.expectedUpdatedAt = row.version
    if (row.formatting) data.formatting = row.formatting
  } else {
    data.groupCode = row.groupCode
    data.subType = row.typeCode
  }
  if (row.noticeChanged && !row.noticeLocked) data.notice = row.notice ? noticeValues(row.notice) : null
  let uploaded = 0
  const pending = row.uploads.filter((file) => !file.id)
  for (const group of groups) {
    if (group.remaining < 0) throw new Error(group.label + '超出数量限制，请移除多余附件')
    for (const file of group.added) {
      if (file.siteId) {
        const result = await projectRequest('/site-photos/selection', 'POST', { ids: [file.siteId], action: 'attach' })
        file.id = result.images[0].id
        keepLocal(row)
        continue
      }
      if (file.id) continue
      onProgress('上传附件 ' + (++uploaded) + '/' + pending.length)
      const result = await projectRequest('/record-attachments?slot=' + group.slot, 'POST', null, { filePath: file.path })
      file.id = result.id
      keepLocal(row)
    }
    if (!group.added.length) continue
    const ids = group.existing.concat(group.added).map((file) => file.id)
    if (group.slot === 'notice_image') data.notice = { ...noticeValues(row.notice), imageIds: ids }
    else if (group.slot === 'record_image') data.imageIds = ids
    else if (group.slot === 'record_file') data.fileIds = ids
    else {
      if (!data.formUploads) data.formUploads = {}
      data.formUploads[group.code] = ids
    }
  }
  // 未变更的附件、通知单、联系单和水印由后端原样保留。
  row.pending = action
  keepLocal(row)
  onProgress(action === 'submit' ? '正在提交' : '正在暂存')
  try {
    if (row.id) return await projectRequest('/records/' + row.id + '/update', 'POST', data)
    return await projectRequest('/records', 'POST', data, { requestId: row.key })
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408) {
      row.pending = ''
      if (error.code === 'RECORD_ATTACHMENT_INVALID') row.uploads.forEach((file) => { file.id = '' })
      if (state.project && row.scope === prefix()) keepLocal(row)
    }
    throw error
  }
}

// 未收到保存回执时先读取原单。只确认与本次提交一致的内容，不自动重放写入。
async function confirmPending(row) {
  let id = row.id
  if (!id) {
    const match = await projectRequest('/records/by-request/' + row.key)
    id = match.id
  }
  const record = id ? await projectRequest('/records/' + id) : null
  if (!record || (row.id && record.updatedAt === row.version)) {
    row.pending = ''
    keepLocal(row)
    return null
  }
  const latest = editRow(record.groupCode, record.subType, record)
  const noticeMatches = !row.noticeChanged || (row.notice
    ? record.notice && JSON.stringify(noticeValues(record.notice)) === JSON.stringify(noticeValues(row.notice))
    : !record.notice)
  const same = noticeMatches && record.recordDate === row.date && record.groupCode === row.groupCode &&
    record.subType === row.typeCode && record.createdByMe &&
    JSON.stringify(contentOf(latest)) === JSON.stringify(contentOf(row)) &&
    row.uploads.every((file) => (latest.existing[file.code] || []).some((item) => item.id === file.id))
  if (same && (row.pending === 'draft' ? record.status === 'draft' : record.status !== 'draft')) return record
  row.id = record.id
  row.pending = ''
  row.conflict = true
  keepLocal(row)
  throw new Error('原单已有不同内容，本机输入已保留')
}

function downloadAttachment(id, source = 'record') {
  const directory = source === 'archive' ? '/archive/files/' : '/record-attachments/'
  const session = state.session
  const project = state.project
  return new Promise((resolve, reject) => wx.downloadFile({
    url: apiBase + '/projects/' + project.projectId + directory + id + '/preview',
    header: { Authorization: 'Bearer ' + session.token },
    success(res) {
      if (session !== state.session || project !== state.project) return reject(new Error('账号或项目已变更'))
      if (res.statusCode === 401) loginPage('登录已失效，请重新登录')
      if (res.statusCode !== 200) return reject(new Error('附件不可用或没有查看权限'))
      resolve(res.tempFilePath)
    },
    fail: () => reject(new Error('附件加载失败，请检查网络')),
  }))
}

async function previewAttachment(id, name) {
  const session = state.session
  const project = state.project
  try {
    const filePath = await downloadAttachment(id)
    if (/\.(pdf|docx?)$/i.test(name)) {
      wx.openDocument({ filePath, fileType: 'pdf', fail: () => toast.error('无法预览此文件') })
    } else {
      wx.previewImage({ urls: [filePath] })
    }
  } catch (error) {
    if (session === state.session && project === state.project) toast.error(error.message)
  }
}
module.exports = {
  supported, canContinue, localCopies, loadLocal, keepLocal, clearLocal, removeFile,
  editRow, contentOf, persist, confirmPending, downloadAttachment, previewAttachment, uploadGroups, saveFile,
}
