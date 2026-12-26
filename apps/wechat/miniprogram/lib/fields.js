const {
  findRecordSubType: definition,
  parseChecklistValue, cellString,
  formatMoney,
  formatPercent,
  formatNumber,
  validateRecordContent,
} = require('./catalog')

function valuesFromRecord(row, form) {
  const values = {}
  const tables = {}
  for (const field of form.fields) {
    const value = row.content[field.id]
    if (field.type === 'table') {
      tables[field.id] = (value || []).map((item) => {
        const fields = {}
        for (const column of field.columns) fields[column.id] = cellString(item[column.id])
        return fields
      })
    } else if (field.type === 'checklist' && Array.isArray(value)) {
      values[field.id] = JSON.stringify(value)
    } else {
      values[field.id] = cellString(value)
    }
  }
  values.hazardLabel = row.content.hazardLabel
  return { values, tables }
}

function choices(field) {
  if (field.type === 'boolean')
    return [
      { value: 'true', label: '是' },
      { value: 'false', label: '否' },
    ]
  return field.options || []
}
function format(field, value, selected) {
  if (selected) return selected.label
  if (!value) return '—'
  if (field.currency) return formatMoney(value)
  if (field.type === 'percent') return formatPercent(value, { ratio: false, decimals: 2 })
  if (field.type === 'integer') return formatNumber(value)
  return field.type === 'datetime' ? value.replace('T', ' ') : value
}
// 各类单据沿用目录顺序，只在业务内容切换处另起一组。
const sectionStarts = {
  construction: { safetyManagerPresent: '现场安全检查' },
  inspection: { issues: '问题与整改', otherSituation: '补充情况与处理' },
  side_station: {
    managersPresent: '人员、材料与设备', managementPersonnelOnDuty: '人员、材料与设备',
    planConformity: '施工与检查', meetConditions: '施工与检查',
    issues: '问题与整改', issuesHandlingSituations: '问题与整改',
  },
  material_inspection: { designRequirement: '设计要求与验收' },
  sampling: { witness: '取样与送检', result: '检验结果与处理' },
  review: { reviewer: '审查结论' },
  acceptance: {
    applicantUnit: '报验与验收', result: '验收结果与整改', acceptanceResult: '验收结果与整改',
    annualInspectionUntil: '后续检查与退场', conclusion: '进场审核',
  },
  check: { replyDate: '回复与处理', issues: '问题与回复' },
  meeting: { host: '会议人员', reminderContent: '会议提醒', content: '会议记录' },
  payment_claim: {
    periodNo: '本期申报与审核', paymentRatio: '支付情况', supervisorOpinion: '审核意见',
    approvalDate: '审批结果', archived: '归档与标记',
  },
  document: { replyRequired: '回复情况' },
  other: { contractPerformance: '履约与成效', issuesHandling: '问题与建议' },
}

const dateAfter = {
  endAt: 'startAt', endTime: 'startTime', sentAt: 'sampledAt', replyDate: 'checkDate',
  approvalDate: 'claimDate', nextCheckDate: 'entryDate', exitDate: 'entryDate',
}

function control(field, values, parent = '', index = -1) {
  const { id, type } = field
  const required =
    !!field.required ||
    (id === 'impactReason' && values.weatherOk === 'false') ||
    (id === 'issues' && values.result === 'fail') ||
    (id === 'rejectReason' && values.conclusion === 'rejected')
  const value = values[id] || ''
  const options = choices(field).slice()
  if (!required && options.length && !options.some((option) => option.value === '')) {
    options.unshift({ label: '未选', value: '' })
  }
  const selected = options.findIndex((option) => option.value === value)
  const short = options.length >= 2 && options.length <= 4
  const unitPicker = ['constructionUnit', 'siteContractor', 'inspectionUnit'].includes(id)
  const after = values[dateAfter[id]] || ''
  const [date, time] = type === 'datetime' ? value.split('T') : [value]
  const example = id === 'keyPartProcess' ? '如：土方回填、桩基浇筑' : field.placeholder
  const wideInput = type === 'text' && (field.label.length > 6 || (example && example.length > 10))
  const numericHint = type === 'percent' ? '0～100' : type === 'decimal' ? '最多两位小数' : ''
  return {
    key: parent ? parent + '-' + index + '-' + id : id,
    parent,
    index,
    id,
    type,
    value,
    required,
    options,
    label: field.label,
    display: format(field, value, options[selected]),
    selected: Math.max(0, selected),
    short, unitPicker,
    stacked: type === 'textarea' || type === 'check' || type === 'datetime' || unitPicker ||
      field.label.length > 9 || (short && (options.length >= 3 || options.some(option => option.label.length > 4))) || !!wideInput,
    startDate: after.slice(0, 10),
    startTime: date && after.slice(0, 10) === date ? after.slice(11) : '',
    date: type === 'date' || type === 'datetime' ? date : '',
    time: time || '',
    limit: field.maxLength || -1,
    hint: example || numericHint || (type === 'integer' ? (field.min === 1 ? '正整数' : '非负整数') : '请填写'),
    inputType: type === 'integer' ? 'number' : ['decimal', 'percent'].includes(type) ? 'digit' : 'text',
  }
}

// 同一份字段定义生成编辑控件和只读详情，明细行和检查项保留电脑端顺序。
function sections(row, options = {}) {
  const result = []
  const form = definition(row.groupCode, row.typeCode)
  const headings = sectionStarts[row.groupCode] || {}
  let group
  for (const field of form.fields) {
    const { id, label } = field
    if (field.type === 'table') {
      group = null
      const rows = row.tables[id]
      result.push({
        id,
        label,
        type: 'table',
        required: field.required,
        count: rows.length,
        add: field.addLabel || '添加一行',
        canAdd: rows.length < (field.maxRows || 20),
      })
      rows.forEach((values, index) => {
        result.push({
          id: id + '-' + index,
          table: id,
          more: index === rows.length - 1 && rows.length < (field.maxRows || 20) ? field.addLabel || '再添加一行' : '',
          index,
          label: label + ' · 第 ' + (index + 1) + ' 行',
          fields: field.columns.map((column) => control(column, values, id, index)),
        })
      })
    } else if (field.type === 'checklist') {
      group = null
      const answers = parseChecklistValue(row.values[id], field.items)
      const fields = field.items.map((question, index) => {
        const options = question.options.map((value, position) => {
          // 核对项首项为正常，目录里的「不涉及」也不属于异常。
          let tone = 'green'
          if (position > 0 && value !== '本专项工程不涉及') {
            tone = position === 2 ? 'red' : 'amber'
          }
          return { label: value, value, tone }
        })
        return control(
          { id: 'answer', type: 'check', label: question.title, required: true, options },
          { answer: answers[index] || '' },
          id,
          index,
        )
      })
      result.push({
        id,
        label,
        fields,
        type: 'checklist',
        count: fields.length,
        answered: answers.filter(Boolean).length,
      })
    } else {
      if (id === 'impactReason' && row.values.weatherOk === 'true' && !row.values.impactReason) continue
      if (id === 'rejectReason' && row.values.conclusion === 'approved' && !row.values.rejectReason) continue
      if (!group || headings[id]) {
        const first = !result.length && form.fields.length >= 6
        group = { id, label: headings[id] || (first ? '基本信息' : ''), fields: [] }
        result.push(group)
      }
      if (field.type === 'hazard' || id === 'contractFileId') {
        const items = (options[id] || []).slice()
        const value = row.values[id]
        if (value && !items.some((item) => item.value === value)) {
          const contract = options.contractFileId ? '原合同暂不可用' : '已关联合同'
          const label = field.type === 'hazard' ? row.values.hazardLabel : contract
          items.unshift({ value, label: label || '原危大工程暂不可用' })
        }
        if (id === 'contractFileId') items.unshift({ value: '', label: '未关联合同（仅计算本条）' })
        const picker = control({ ...field, options: items }, row.values)
        picker.short = false
        picker.stacked = true
        picker.reference = true
        group.fields.push(picker)
      } else {
        group.fields.push(control(field, row.values))
      }
    }
  }
  return result
}
// 必填统计直接读取输入值。表格数字在序列化时会转为数值，不能把尚未填写的数量当成 0。
function missingFields(row, blocks) {
  const missing = []
  for (const block of blocks) {
    if (block.type === 'table' && block.required && !block.count) {
      missing.push({ key: block.id, message: '请至少添加一行' + block.label })
    }
    for (const field of block.fields || []) {
      if (field.type === 'check') continue
      const source = field.parent ? row.tables[field.parent][field.index] : row.values
      const value = cellString(source[field.id]).trim()
      if (field.type === 'datetime' && value.endsWith('T')) {
        missing.push({ key: field.key, message: '请选择' + field.label + '的时分' })
      }
      if (!field.required || value) continue
      const action = field.reference || field.options.length || field.type === 'date' || field.type === 'datetime' ? '请选择' : '请填写'
      missing.push({ key: field.key, message: action + field.label })
    }
  }
  if (row.notice && !row.noticeLocked) {
    if (!row.notice.processingTime) missing.push({ key: 'notice-processingTime', message: '请选择通知单处理时间' })
    if (!row.notice.reason.trim()) missing.push({ key: 'notice-reason', message: '请填写通知单事由' })
  }
  return missing
}

// 使用电脑端校验原文。明细错误定位到具体行和列，跨字段规则定位到需要修改的一项。
function recordIssue(form, content) {
  const message = validateRecordContent(form, content)
  if (!message) return null
  for (const field of form.fields) {
    if (field.type === 'table') {
      for (const index of content[field.id].keys()) {
        const prefix = field.label + '第 ' + (index + 1) + ' 行'
        if (!message.startsWith(prefix)) continue
        const column = field.columns.find(item => message.startsWith(prefix + item.label))
        if (column) return { key: field.id + '-' + index + '-' + column.id, message }
      }
    }
    if (validateRecordContent({ fields: [field] }, content)) return { key: field.id, message }
  }
  const target = form.fields.find(({ id }) => {
    const start = dateAfter[id]
    return start && content[id] && content[start] && content[id] < content[start]
  })
  if (target) return { key: target.id, message }
  if (content.conclusion === 'approved' && content.rejectReason) return { key: 'rejectReason', message }
  return { key: '', message }
}

module.exports = { sections, valuesFromRecord, missingFields, recordIssue }
