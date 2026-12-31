import type { RecordChecklistItemDef, RecordFieldDef } from "./catalog-groups/types"

export interface VoiceFields {
  values: Record<string, string>
  tables: Record<string, Readonly<Record<string, string>>[]>
}

export interface VoiceChange {
  before: VoiceFields
  after: VoiceFields
  count: number
}

export interface VoiceTimeEdits {
  recordDate?: string
  clear?: string[]
  clockOnly?: string[]
  personnelDates?: Record<string, string>
}

interface Options {
  timeEdits?: VoiceTimeEdits
  checklist: (value: string, items: readonly RecordChecklistItemDef[]) => (string | null)[]
  fresh: boolean
  touched: ReadonlySet<string>
  rowChoices?: Readonly<Record<string, string>>
  previous?: VoiceChange
}

// 两端共用同一套回填规则。只补空白或更正上次自动填写且未经手改的值。
export function voiceChanges(
  fields: readonly RecordFieldDef[], current: VoiceFields, proposed: VoiceFields, options: Options,
): VoiceChange {
  const before: VoiceFields = { values: {}, tables: {} }
  const after: VoiceFields = { values: {}, tables: {} }
  const { previous, checklist } = options
  let count = 0
  // 记录日期始终有默认值，只有服务端从明确的日期指令中提取的值才允许替换它。
  const date = options.timeEdits?.recordDate
  if (date && date !== current.values.recordDate && /^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    const day = new Date(date + "T00:00:00Z")
    if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date) {
      before.values.recordDate = current.values.recordDate ?? ""
      after.values.recordDate = date
      count++
    }
  }
  for (const field of fields) {
    const key = field.id
    if (field.type === "hazard" || key === "projectName" || key === "contractFileId") continue
    if (field.type === "table") {
      const rows = current.tables[key] ?? []
      const edits = key === "items" ? options.rowChoices : key === "personnel" ? options.timeEdits?.personnelDates : undefined
      if (edits) {
        // 行号只能定位已有的行，且本人手动维护的列不由语音覆盖。
        const column = key === "items" ? "result" : "validUntil"
        const identity = key === "items" ? "itemName" : "name"
        const next = rows.map((row, i) => {
          const value = edits[String(i + 1)]
          if (value === undefined || value === row[column] || options.touched.has(key + "-" + i + "-" + column)) return row
          if (column === "result" && value !== "conform" && value !== "nonconform") return row
          if (column === "validUntil" && value && !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return row
          const prior = previous?.after.tables[key]?.[i]
          if (previous?.before.tables[key]?.[i]?.[column]) return row
          if (row[column] && (prior?.[column] !== row[column] || prior?.[identity] !== row[identity])) return row
          if (!value && !row[column]) return row
          return { ...row, [column]: value }
        })
        if (!next.some((row, i) => row !== rows[i])) continue
        before.tables[key] = rows
        after.tables[key] = next
        count++
        continue
      }
      if ((key === "items" || key === "personnel") && previous?.before.tables[key]?.length) continue
      const next = proposed.tables[key]
      if (!next || !next.length) continue
      const unchanged = JSON.stringify(rows) === JSON.stringify(previous?.after.tables[key])
      if ((rows.length || previous?.after.tables[key]) && !unchanged) continue
      if (JSON.stringify(rows) === JSON.stringify(next)) continue
      before.tables[key] = rows
      after.tables[key] = next
    } else {
      const value = current.values[key] ?? ""
      const temporal = field.type === "date" || field.type === "datetime"
      const clear = temporal && options.timeEdits?.clear?.includes(key)
      let next = clear ? "" : proposed.values[key]
      if (next === undefined || (!clear && !next.trim())) continue
      if (field.type === "datetime" && value && !clear && options.timeEdits?.clockOnly?.includes(key)) {
        next = value.slice(0, 10) + next.slice(10)
      }
      if (field.type === "checklist") {
        const selected = checklist(value, field.items)
        const additions = checklist(next, field.items)
        const original = checklist(previous?.before.values[key] ?? "", field.items)
        const filled = checklist(previous?.after.values[key] ?? "", field.items)
        next = JSON.stringify(selected.map((answer, i) => {
          if (options.touched.has(key + "-" + i)) return answer
          const wasFilled = filled[i] !== original[i]
          const unchanged = answer === filled[i] && wasFilled
          if (wasFilled && !unchanged) return answer
          return (!answer || unchanged) ? additions[i] ?? answer : answer
        }))
      } else {
        if ((temporal || field.type === "boolean" || field.type === "select") && options.touched.has(key)) continue
        const unchanged = value === previous?.after.values[key]
        // 用户主动清空也算修改。再次录音时不要把刚删掉的内容补回去。
        if (previous?.after.values[key] !== undefined && !unchanged) continue
        const initial = options.fresh && field.type === "boolean" && !options.touched.has(key)
          && value === String(field.defaultBoolean ?? true)
        if (value.trim() && !initial && !unchanged) continue
        if (key === "conclusion" && next === "approved" && current.values.rejectReason) continue
        if (key === "rejectReason" && (after.values.conclusion ?? current.values.conclusion) === "approved") continue
      }
      if (value === next) continue
      before.values[key] = value
      after.values[key] = next
    }
    count++
  }
  // 也要核对另一端已手填或上一轮填入的时间，不能只比较同一段语音。
  for (const [first, last] of [["startAt", "endAt"], ["startTime", "endTime"], ["sampledAt", "sentAt"],
    ["entryDate", "exitDate"], ["entryDate", "nextCheckDate"], ["checkDate", "replyDate"], ["claimDate", "approvalDate"]] as const) {
    const a = after.values[first] ?? current.values[first]
    const b = after.values[last] ?? current.values[last]
    if (!a || !b || a <= b) continue
    for (const key of [first, last]) {
      if (after.values[key] === undefined) continue
      delete before.values[key]
      delete after.values[key]
      count--
    }
  }
  return { before, after, count }
}

// 追加口述时保留更早的自动选择，用户手动改过的答案仍由 touched 保护。
export function rememberChoices(previous: VoiceChange | undefined, patch: VoiceChange): VoiceChange {
  if (!previous) return patch
  return {
    count: patch.count,
    before: {
      values: { ...patch.before.values, ...previous.before.values },
      tables: { ...patch.before.tables, ...previous.before.tables },
    },
    after: {
      values: { ...previous.after.values, ...patch.after.values },
      tables: { ...previous.after.tables, ...patch.after.tables },
    },
  }
}
