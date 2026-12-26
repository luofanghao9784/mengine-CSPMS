const { fillFromScene } = require('./photo-scenes')
const { apiBase } = require('./config')
const { state, loginPage, toast } = require('./session')
const { findRecordSubType, recordTailCapability } = require('./catalog')

function timeText(time) {
  return new Date(Date.parse(time) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
}

// 与电脑端的拍摄用途一致。通用水印照片可带入记录图片，报验及专项照片有各自的附件栏。
function destination(photo) {
  if (photo.category.startsWith('material_inspection.')) return 'files'
  return photo.fieldCode || 'images'
}
function matchesForm(photo, group, kind) {
  const form = findRecordSubType(group, kind)
  if (!form) return false
  if (photo.category === 'photo') return recordTailCapability(form).images
  if (photo.category.startsWith('material_inspection.')) return group === 'material_inspection' && kind === 'entry'
  return group + '.' + kind === photo.category
}

function downloadPhoto(id) {
  const { project, session } = state
  const path = '/site-photos/' + id
  return new Promise((resolve, reject) => wx.downloadFile({
    url: apiBase + '/projects/' + project.projectId + path,
    header: { Authorization: 'Bearer ' + session.token },
    success(res) {
      if (project !== state.project || session !== state.session) return reject(new Error('项目或账号已切换'))
      if (res.statusCode === 401) loginPage('登录已失效，请重新登录')
      if (res.statusCode !== 200) return reject(new Error('照片不可用或没有查看权限'))
      resolve(res.tempFilePath)
    },
    fail: () => reject(new Error('照片下载失败，请检查网络')),
  }))
}
async function previewPhoto(e) {
  const { id } = e.currentTarget.dataset
  try {
    const path = await downloadPhoto(id)
    wx.previewImage({ urls: [path] })
  } catch (error) {
    toast.error(error.message)
  }
}

function addPhotos(row, { scene: photo, ids, images }, groups) {
  if (images.length !== ids.length || images.some(file => !file.id)) throw new Error('未取得影像附件，请重新选择')
  const code = destination(photo)
  const group = groups.find((item) => item.code === code)
  if (!matchesForm(photo, row.groupCode, row.typeCode) || !group) throw new Error('照片用途与当前记录不一致')
  if (group.limit && group.count + ids.length > group.limit) throw new Error('此栏的附件数量已达上限')
  if (row.uploads.some((item) => ids.includes(item.siteId))) throw new Error('已选入这张影像')
  if (photo.hazardId && row.values.hazardId && row.values.hazardId !== photo.hazardId) {
    throw new Error('请选择同一危大工程的影像')
  }
  const category = photo.category.split('.')[1]
  const material = row.groupCode === 'material_inspection'
  if (material && row.values.category && row.values.category !== category) throw new Error('报验类别与所选影像不一致')
  row.values = fillFromScene(row.values, photo)
  if (photo.category === 'photo') {
    const part = ['inspectionPart', 'sidePart', 'part', 'usagePart', 'samplingPart', 'testPart', 'location']
      .find((key) => Object.hasOwnProperty.call(row.values, key))
    if (part && !row.values[part]) row.values[part] = photo.part
  }
  for (const [i, file] of images.entries()) {
    row.uploads.push({
      siteId: ids[i], id: file.id, code, name: file.fileName, path: ids[i], saved: true,
      hazardId: photo.hazardId || '', material: material ? category : '',
    })
  }
}

module.exports = { timeText, downloadPhoto, previewPhoto, addPhotos }
