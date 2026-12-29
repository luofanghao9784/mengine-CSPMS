const { localCopies } = require('./record-editor')
const { icons, open, context, state } = require('./session')
const { findRecordSubType } = require('./catalog')
const { batches, discardBatch } = require('./camera-drafts')
const { categories } = require('./photo-scenes')
const { timeText } = require('./site-photos')

function draftsForProject() {
  const records = localCopies().map(row => ({
    key: row.key, recordId: row.id || '', icon: icons[row.groupCode], title: findRecordSubType(row.groupCode, row.typeCode).label,
    date: row.date, value: row.pending ? '待核对' : row.conflict ? '有冲突' : '仅存本机', savedAt: row.savedAt,
  }))
  const photos = batches().map(row => {
    const selected = row.photos.filter(photo => !row.choosing || photo.picked)
    const done = selected.filter(photo => photo.id).length
    return {
      date: row.photos[0].capturedAt ? timeText(row.photos[0].capturedAt).slice(0, 10) : '',
      key: 'batch-' + row.id, batch: row.id, icon: 'camera', savedAt: row.savedAt,
      title: categories.find(item => item.value === row.scene.category).label + ' · ' + row.photos.length + ' 张',
      value: row.started ? (done === selected.length ? (row.scene.category === 'photo' ? '待归档' : '待带入') : '待续传 ' + done + '/' + selected.length) : '待拍摄整理',
    }
  })
  return records.concat(photos).sort((a, b) => b.savedAt - a.savedAt).map(row => ({
    ...row, subtitle: row.savedAt ? timeText(new Date(row.savedAt).toISOString()) : '',
  }))
}
function continueLocal(e) {
  if (this.project !== state.project || !context().canView) return
  const item = draftsForProject().find(row => row.key === e.currentTarget.dataset.key)
  if (!item) return
  if (item.batch) open('photo', { batch: item.batch })
  else open('edit', { local: item.key })
}
function removeBatch(e) {
  const { batch } = e.currentTarget.dataset
  this.selectComponent('#feedback').confirm({
    title: '删除这组本机照片？', content: '仅清除本机暂存，已上传的照片不受影响。', danger: true, confirmText: '删除',
    success: ({ confirm }) => {
      if (!confirm || this.project !== state.project) return
      discardBatch(batch)
      this.setData({ drafts: draftsForProject() })
    },
  })
}
module.exports = { draftsForProject, continueLocal, removeBatch }
