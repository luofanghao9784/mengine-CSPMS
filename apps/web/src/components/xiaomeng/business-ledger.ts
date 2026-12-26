import { findRecordSubType } from "../daily-records/catalog"
import { buildLedgerCsv, buildLedgerTableCsv, ledgerCsvFileName, saveCsvFile } from "../ledgers/ledger-csv"
import { buildLedgerDisplayColumns } from "../ledgers/ledger-page"
import { defaultLedgersApi } from "../ledgers/ledgers-api"
import { isLedgerTableList, type LedgerRecordItem } from "../ledgers/types"
import type { Values } from "./business-api"

export async function exportLedger(projectId: string, args: Values, signal: AbortSignal) {
  const list = await defaultLedgersApi.list(projectId, signal)
  if (!list.ok) throw new Error(list.error.message)
  const card = list.data.items.find((item) => item.code === args.code)
  if (!card) throw new Error("台账不存在")
  const subType = typeof args.subType === "string" ? args.subType : card.subTypes[0]?.code
  const records: LedgerRecordItem[] = []
  const rows: (readonly string[])[] = []
  let columns: readonly string[] = []
  let projectName = ""
  let total: number | undefined
  for (let page = 1; ; page++) {
    const result = await defaultLedgersApi.listRecords({
      projectId, code: card.code, subType, page, pageSize: 200, signal,
      from: typeof args.from === "string" ? args.from : undefined,
      to: typeof args.to === "string" ? args.to : undefined,
      status: args.status as LedgerRecordItem["status"] | undefined,
    })
    if (!result.ok) throw new Error(result.error.message)
    const data = result.data
    total ??= data.total
    const previous = rows.length + records.length
    if (isLedgerTableList(data)) {
      columns = data.columns
      projectName = data.projectName
      rows.push(...data.rows)
    } else {
      records.push(...data.items)
    }
    const count = rows.length + records.length
    if (total !== data.total || count > total || (count < total && count === previous)) {
      throw new Error("台账数据发生变化，请重新查询后导出")
    }
    if (total === count) break
  }

  let csv: string
  if (card.source === "records") {
    const form = findRecordSubType(card.groupCode ?? "", subType ?? "")
    if (!form || !("fields" in form)) throw new Error("请选择有效的台账子类")
    const names = Object.fromEntries(card.subTypes.map((item) => [item.code, item.label]))
    const fields = buildLedgerDisplayColumns(form, names, card.subTypes.length > 1)
    csv = buildLedgerCsv(
      fields.map((field) => field.header), records.map((record) => fields.map((field) => field.value(record))),
    )
  } else {
    const reminder = card.source === "reminder_events"
    csv = buildLedgerTableCsv(reminder ? card.name + "（事件提醒）" : card.name,
      projectName, columns, rows, reminder ? "项目名称" : "工程名称")
  }
  signal.throwIfAborted()
  const fileName = ledgerCsvFileName(card.name)
  saveCsvFile(csv, fileName)
  const recorded = await defaultLedgersApi.recordExport(projectId, card.code)
  if (!recorded.ok) throw new Error(`文件已导出，登记下载量失败。${recorded.error.message}`)
  return { fileName, total, downloadCount: recorded.data.downloadCount }
}
