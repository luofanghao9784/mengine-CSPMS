const { state, context } = require('./session')
const { apiBase } = require('./config')
const { categories } = require('./photo-scenes')

function prefix() {
  if (!state.project || !state.me || !context().canCreate) return ''
  return ['camera', apiBase, state.me.user.id, state.project.tenantId, state.project.projectId, ''].join('|')
}
function root(id) {
  return wx.env.USER_DATA_PATH + '/field-' + id + '-'
}
function owned(id, path) {
  return path && path.startsWith(root(id)) && /^[a-z0-9-]+\.jpg$/.test(path.slice(root(id).length))
}
function readBatch(id) {
  const scope = prefix()
  if (!scope || !/^[a-zA-Z0-9-]+$/.test(id)) return null
  const row = wx.getStorageSync(scope + id)
  if (!row || row.scope !== scope || row.id !== id || !row.photos.length ||
      !categories.some(item => item.value === row.scene.category) ||
      !row.photos.every(photo => owned(id, photo.src))) return null
  return row
}
function batches() {
  const scope = prefix()
  if (!scope) return []
  return wx.getStorageInfoSync().keys.filter(key => key.startsWith(scope))
    .map(key => readBatch(key.slice(scope.length))).filter(Boolean).sort((a, b) => b.savedAt - a.savedAt)
}
function cleanup(id, photos) {
  for (const photo of photos) {
    if (!owned(id, photo.src)) continue
    try {
      wx.getFileSystemManager().unlinkSync(photo.src)
    } catch (error) {
      console.warn('清理本机暂存照片失败', error.errno)
    }
  }
}
// 先复制新增照片，整组写入成功后再清理已移除的旧文件。失败时原清单仍可用。
function saveBatch(id, data) {
  const scope = prefix()
  if (!scope || !/^[a-zA-Z0-9-]+$/.test(id) || !data.photos.length || data.inForm) throw new Error('当前照片无法暂存')
  const previous = readBatch(id)
  const added = []
  try {
    const fs = wx.getFileSystemManager()
    const photos = data.photos.map((photo, index) => {
      if (previous && previous.photos.some(old => old.src === photo.src)) return photo
      const src = root(id) + Date.now() + '-' + index + '-' + Math.random().toString(36).slice(2) + '.jpg'
      fs.copyFileSync(photo.src, src)
      added.push({ src })
      return { ...photo, src }
    })
    const row = { scope, id, photos, scene: data.scene, savedAt: Date.now(), started: !!data.started, choosing: data.choosing }
    wx.setStorageSync(scope + id, row)
    if (previous) cleanup(id, previous.photos.filter(old => !photos.some(photo => photo.src === old.src)))
    return photos
  } catch (error) {
    cleanup(id, added)
    throw new Error('本机暂存失败，请检查存储空间后重试')
  }
}
function discardBatch(id) {
  const row = readBatch(id)
  if (!row) return
  wx.removeStorageSync(row.scope + id)
  cleanup(id, row.photos)
}
module.exports = { batches, readBatch, saveBatch, discardBatch }
