// 沿用电脑端 site-photos/scenes.ts 的拍摄用途与字段顺序，选项、附件栏和限制读取每日记录目录。
const { DAILY_RECORD_GROUPS, findRecordSubType, recordTailCapability, recordUploadFields } = require('./catalog')
const materialForm = findRecordSubType('material_inspection', 'entry')
const MATERIAL_CATEGORY_OPTIONS = materialForm.fields.find(field => field.id === 'category').options

const inspection = { part: 'inspectionPart', subject: 'workName' }
const station = { part: 'sidePart', subject: 'keyPartProcess' }
const acceptance = { part: 'part', subject: 'workName', extra: 'applicantUnit' }
const meeting = { subject: 'topic', extra: 'meetingAt', part: 'location' }

// 同一份字段映射用于相机预填和写回。字段名称及控件类型沿用每日记录。
const bindings = {
  'inspection.safety': inspection,
  'inspection.quality': inspection,
  'inspection.hazard': { part: 'part' },
  'side_station.safety': station,
  'side_station.quality': station,
  'side_station.hazard': { part: 'part', subject: 'onsiteSupervisionName' },
  'material_inspection.entry': { subject: 'name', part: 'usagePart', extra: 'specification' },
  'sampling.witness': { subject: 'sampleName', part: 'samplingPart', extra: 'sampleModel' },
  'sampling.parallel': { part: 'testPart', subject: 'testItem', extra: 'quantity' },
  'acceptance.equipment_entry': { subject: 'equipmentName', extra: 'specification', part: 'usagePart' },
  'acceptance.safety': acceptance,
  'acceptance.hazard': { part: 'part', extra: 'inspectionUnit' },
  'acceptance.inspection_lot': acceptance,
  'acceptance.division': acceptance,
  'acceptance.unit': acceptance,
  'check.periodic': { subject: 'topic', part: 'organizer', extra: 'checkDate' },
  'check.special': { subject: 'topic', part: 'category', extra: 'checkDate' },
  'check.external': { subject: 'reason', part: 'checkUnit', extra: 'checkDate' },
  'check.migrant_worker': { part: 'inspector', extra: 'checkDate', subject: 'content' },
  'meeting.first_site': meeting,
  'meeting.regular': { subject: 'meetingName', extra: 'meetingAt', part: 'location' },
  'meeting.topic': meeting,
}

const materialOptions = MATERIAL_CATEGORY_OPTIONS.map(({ value, label }) => ({
  value: 'material_inspection.' + value,
  label: label + '报验',
}))

const categories = [
  { value: 'photo', label: '现场进度照片', group: '' },
  ...DAILY_RECORD_GROUPS.flatMap((group) => {
    if (group.code === 'material_inspection')
      return materialOptions.map((option) => ({ ...option, group: group.label }))
    return group.subTypes
      .map((type) => ({ value: group.code + '.' + type.code, label: type.label, group: group.label }))
      .filter((option) => bindings[option.value])
  }),
]

function photoDefinition(category) {
  const [group, type] = category.split('.')
  if (!group || !type) return undefined
  const subType = group === 'material_inspection' ? 'entry' : type
  const definition = findRecordSubType(group, subType)
  const binding = bindings[group + '.' + subType]
  if (!definition || !binding) return undefined
  const fields = Object.keys(binding).map((key) => {
    const field = definition.fields.find((item) => item.id === binding[key])
    return { key, field }
  })
  const destinations = recordUploadFields(definition).filter(
    (field) =>
      category === 'check.external' ||
      (category === 'check.migrant_worker' &&
        (field.code === 'spot_check_form' || field.code === 'other_check_record')),
  )
  return {
    group,
    subType,
    definition,
    fields,
    destinations,
    material: group === 'material_inspection' ? type : undefined,
  }
}

// 表单长文本只在照片上显示摘要，回填时保留表单原文。
function photoSummary(value) {
  const line = value.replace(/\s+/gu, ' ').trim()
  const chars = Array.from(line)
  return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : line
}

function initialScene(category, values = {}, fieldCode) {
  const definition = photoDefinition(category)
  const scene = {
    category,
    part: '',
    subject: '',
    extra: '',
    fieldCode: fieldCode || (definition && definition.destinations[0] ? definition.destinations[0].code : ''),
  }
  if (category.endsWith('.hazard') && values.hazardId) scene.hazardId = values.hazardId
  for (const { key, field } of (definition ? definition.fields : [])) {
    const value = values[field.id] == null ? '' : String(values[field.id])
    scene[key] = value.length > 100 ? photoSummary(value) : value
  }
  return scene
}

function fillFromScene(values, scene) {
  const next = { ...values }
  const definition = photoDefinition(scene.category)
  if (!next.category && definition && definition.material) next.category = definition.material
  if (!next.hazardId && scene.hazardId && scene.category.endsWith('.hazard')) next.hazardId = scene.hazardId
  for (const { key, field } of (definition ? definition.fields : [])) {
    if (!next[field.id] && scene[key]) next[field.id] = scene[key].trim()
  }
  return next
}

function photoCapacity(scene, existing = 0) {
  const definition = photoDefinition(scene.category)
  if (!definition) return 12
  const target = definition.destinations.find(item => item.code === scene.fieldCode)
  const limit = definition.material ? 3 : target && target.max
  return Number.isFinite(limit) ? Math.max(0, limit - existing) : 12
}

function watermarkDetails(scene) {
  if (scene.category === 'photo') return scene.part.trim()
  const definition = photoDefinition(scene.category)
  const name = categories.find(option => option.value === scene.category)
  if (!definition || !name) return ''
  const details = definition.fields.map(({ field, key }) => {
    const value = (scene[key] || '').trim()
    if (field.type === 'select') {
      const option = field.options.find(item => item.value === value)
      return option && option.label
    }
    if (field.type === 'datetime') return value.replace('T', ' ').trim()
    return photoSummary(value)
  })
  return [name.label, ...details].filter(Boolean).join(' · ')
}

function validatePhotoScene(scene, attach) {
  if (attach && scene.category.endsWith('.hazard') && !scene.hazardId) throw new Error('请选择危大工程')
  if (scene.category.startsWith('meeting.') && scene.extra) {
    const time = new Date(scene.extra + ':00Z')
    if (!Number.isFinite(time.getTime()) || time.toISOString().slice(0, 16) !== scene.extra) {
      throw new Error('请选择完整的会议时间')
    }
  }
}
// 从记录补拍时仅开放当前表单允许的照片栏。
function formScene(row, code) {
  const material = row.groupCode === 'material_inspection'
  const kind = material ? row.values.category || 'material' : row.typeCode
  const category = row.groupCode + '.' + kind
  const definition = photoDefinition(category)
  if (!definition) {
    // 没有专用拍摄用途的表单，用通用水印带回记录图片。
    const form = findRecordSubType(row.groupCode, row.typeCode)
    return code === 'images' && form && recordTailCapability(form).images ? initialScene('photo') : null
  }
  if (definition.destinations.length) {
    if (!definition.destinations.some(field => field.code === code)) return null
  } else if (code !== (material ? 'files' : 'images')) return null
  return initialScene(category, row.values, definition.destinations.length ? code : '')
}

function sceneOf(photo) {
  const { category, part, subject, extra, fieldCode, hazardId } = photo
  const scene = { category, part: part.trim(), subject: subject.trim(), extra: (extra || '').trim(), fieldCode: fieldCode || '' }
  if (hazardId) scene.hazardId = hazardId
  return scene
}

function changePurpose(old, category) {
  if (old.category === category) return old
  const from = photoDefinition(old.category)
  const to = photoDefinition(category)
  if (from && to && from.material && to.material) return { ...old, category }
  const scene = initialScene(category)
  const hasPart = definition => !definition || definition.fields.some(({ key, field }) =>
    key === 'part' && field.label.includes('部位'))
  if (hasPart(from) && hasPart(to)) scene.part = old.part
  return scene
}

function sceneFields(scene, fixed, hazards) {
  const definition = photoDefinition(scene.category)
  if (!definition) return [{ key: 'part', label: '拍摄部位', type: 'text' }]
  const fields = []
  const select = (key, label, options) => {
    const index = options.findIndex(item => item.value === scene[key])
    fields.push({ key, label, type: 'select', options, index: Math.max(0, index),
      display: index < 0 ? '' : options[index].label, locked: !!(fixed && fixed[key]) })
  }
  if (!fixed && definition.destinations.length) {
    select('fieldCode', '照片归属', definition.destinations.map(item => ({
      value: item.code, label: item.label.replace(/^上传/u, ''),
    })))
  }
  if (scene.category.endsWith('.hazard')) select('hazardId', '危大工程', hazards)
  for (const { key, field } of definition.fields) {
    if (field.type === 'select') select(key, field.label, field.options)
    else fields.push({ key, label: field.label, type: field.type, locked: !!(fixed && fixed[key]),
      date: scene[key].slice(0, 10), time: scene[key].slice(11) })
  }
  return fields
}

module.exports = {
  categories, materialOptions, photoDefinition, formScene, initialScene, changePurpose,
  fillFromScene, photoCapacity, watermarkDetails, validatePhotoScene, sceneOf, sceneFields,
}
