import { Button } from "@/components/ui/button"
import { formatDate } from "@lanyun/ui"
import { Pagination } from "@/components/business/pagination"
import { useEffect, useRef, useState } from "react"
import { verifyOperation } from "./business-verification"
import { CONSTRUCTION_PURPOSE_OPTIONS } from "../project-home/types"
import { HAZARD_STATUS_OPTIONS } from "../hazards/types"
import { findRecordSubType } from "../daily-records/catalog"
import {
  asObject, FieldIssue, requestPath, runTool, type BusinessTool, type Manifest, type Values, type Workspace,
} from "./business-api"
import {
  currentRecordTab, initialValues, loadManifest, suggestedValues, type BusinessPlan,
} from "./business-context"
import { formFields, prepareValues, sourceFor } from "./business-form"
import { BusinessResult, linksTo, relatedDetail, selectedValues, summary } from "./business-results"
import { askFor, checkDetails, loadOriginal, type FollowUp } from "./business-followup"
import { readReceipt, receiptQuery } from "./business-receipt"
import styles from "./business.module.css"

export interface Outcome {
  manifest: Manifest
  tool: BusinessTool
  args: Values
  data: unknown
  verification?: string
  verificationError?: string
  recheck?: {
    workspace: Workspace
    before?: { marker?: unknown; folder?: unknown }
    detail?: ReturnType<typeof receiptQuery>
  }
  receivedAt?: string
  file?: File
}

export interface Opening {
  manifest: Manifest
  tool: BusinessTool
  values: Values
  file?: File
  review?: Values
  target?: string
  question?: string
  followUp?: FollowUp
  original?: Values
  selectedNames?: Record<string, string>
  intent?: string
  preparation?: string
  verify?: boolean
  remaining: BusinessPlan[]
  source?: Outcome
}

export function resultRows(data: unknown): Values[] {
  const result = asObject(data)
  // 参建单位详情也有 projects，项目详情也可能有 staff。不能用关联对象代替详情本身。
  if (result.party) return [asObject(result.party)]
  if (result.id || result.memberId) return [result]
  const list = Array.isArray(data) ? data : result.items ?? result.folders ?? result.staff ?? result.projects
  if (Array.isArray(list)) return list.map(asObject)
  if (!Object.keys(result).length) return []
  return [result]
}

export function failedCount(data: unknown) {
  const { results } = asObject(data)
  return Array.isArray(results) ? results.filter((row) => asObject(row).ok === false).length : 0
}

function mergeFields(previous: Values, patch: Values) {
  const values = { ...previous, ...patch }
  if (patch.firstContact) values.firstContact = { ...asObject(previous.firstContact), ...asObject(patch.firstContact) }
  if (values.category !== previous.category && !patch.content) delete values.content
  if (values.groupCode !== previous.groupCode || values.subType !== previous.subType) {
    if (!patch.subType && values.groupCode !== previous.groupCode) delete values.subType
    if (!patch.content) delete values.content
    delete values.formUploads
  } else if (patch.content && typeof patch.content === "object") {
    // 模型有时会在正文外再套一层子类名称，查询后直接修改和追问补填都需处理。
    const content = asObject(patch.content)
    const subType = String(values.subType)
    const nested = asObject(content[subType])
    const wrapped = findRecordSubType(String(values.groupCode), subType) &&
      Object.keys(content).length === 1 && Object.keys(nested).length > 0
    values.content = { ...asObject(previous.content), ...(wrapped ? nested : content) }
  }
  return values
}

function matchesName(row: Values, name: string) {
  return [row.name, row.title, row.fileName, row.displayName, row.summary, row.projectName, row.part, row.reason].includes(name)
}

async function resolveReference(
  source: Outcome | undefined, plan: BusinessPlan, tool: BusinessTool, manifest: Manifest,
  workspace: Workspace, signal: AbortSignal,
) {
  const name = plan.matchName
  if (name && !plan.rowNumber) {
    if (tool.path.includes("/:code")) {
      const entries = manifest.ledgers.filter((entry) => entry.name === name)
      if (entries.length !== 1) throw new Error("请从台账目录中指定要使用的台账。")
      return { values: { ...plan.args, code: entries[0]!.code }, target: name }
    }
    const key = Array.from(tool.path.matchAll(/:(\w+)/gu), (match) => match[1]).findLast((field) => field !== "pid")
    const listId = key && sourceFor(key, tool)
    const list = manifest.tools.find((item) => item.id === listId && item.kind === "query" && item.method === "GET")
    const filter = list && ["name", "q"].find((field) => list.query[field])
    if (list && filter && source?.tool.id !== list.id && !Object.values(list.query).some((field) => field.required)
      && !(source && linksTo(source.tool, tool))) {
      const args = { [filter]: name }
      const data = await runTool(list, workspace, args, signal)
      source = { tool: list, manifest, args, data }
    }
  }
  if (!source || !manifest.tools.some((item) => item.id === source.tool.id)) {
    throw new Error("请先查询要使用的对象，再指定结果中的条目。")
  }
  const rows = resultRows(source.data)
  const matches = rows.filter((row, index) => {
    if (plan.rowNumber && index + 1 !== plan.rowNumber) return false
    return !plan.matchName || matchesName(row, plan.matchName)
  })
  if (name && !plan.rowNumber && Number(asObject(source.data).total) > rows.length) {
    throw new Error("同名查询还有其他页，请缩小范围或指定本页序号。")
  }
  if (matches.length !== 1) {
    throw new Error(matches.length ? "有多个同名结果，请指定本页第几条。" : "本页没有找到这条记录，请核对名称或序号。")
  }
  const row = matches[0]!
  const detail = relatedDetail(source.tool, tool, manifest)
  let selected: Values | undefined
  let original = source
  if (detail) {
    const params = selectedValues(source.tool, manifest, source.data, row, source.args, detail)
    if (params) {
      const data = await runTool(detail, workspace, params, signal)
      original = { tool: detail, args: params, data, manifest }
      selected = selectedValues(detail, manifest, data, asObject(asObject(data).party ?? data), params, tool)
    }
  } else {
    selected = selectedValues(source.tool, manifest, source.data, row, source.args, tool)
  }
  if (!selected) throw new Error("这条结果当前不支持该操作，请从结果中选择可用功能。")
  // 局部修改时，列表里的旧值不能充当用户指定的变更。
  if (["project_edit", "staff_edit", "worker_edit", "party_edit", "platform_party_edit",
    "contact_edit", "platform_contact_edit"].includes(tool.id)) {
    for (const key of Object.keys(tool.body)) delete selected[key]
  }
  const values = mergeFields(selected, plan.args)
  for (const [key, value] of Object.entries(selected)) {
    if (/^(?:id|ids|rid|wid|mid|targetType|expectedStatus|reviewVersion|rowSnapshot|updatedAt)$|Ids?$/u.test(key)) {
      values[key] = value
    }
  }
  return { values, target: summary(row, rows.indexOf(row)), original }
}

export interface ConversationReply {
  content: string
  outcomes: Outcome[]
  opening?: Opening
  error?: string
}

// 每次新一轮、确认后续办都重新核对范围。这里只有查询能发出业务请求，写入统一交给确认表单。
export async function advance(
  workspace: Workspace, plans: BusinessPlan[], signal: AbortSignal, previous?: Outcome, pending?: Opening,
  completed?: Outcome, intent = "",
): Promise<ConversationReply> {
  signal.throwIfAborted()
  const outcomes = completed ? [completed] : []
  let source = completed ?? pending?.source ?? previous
  const describe = () => outcomes.map(({ tool, data, verification }) => {
    if (failedCount(data)) return `「${tool.title}」有失败项，后续步骤已停止。${verification ?? ""}`
    if (verification) return `「${tool.title}」${tool.kind === "operation" ? "办理成功。" : ""}${verification}`
    return `「${tool.title}」${tool.kind === "query" ? "查询完成" : "办理成功"}。`
  }).join("")
  const unverified = completed ? `「${completed.tool.title}」已收到办理回执。本次回查未通过，已停止后续步骤。请勿重复提交。` : ""
  if (completed?.verificationError) return { outcomes, content: unverified, error: completed.verificationError }
  if (failedCount(completed?.data)) return { outcomes, content: describe() }
  const check = completed && pending?.verify
    ? receiptQuery(completed.tool, completed.args, completed.manifest, completed.data) : undefined
  if (!plans.length && !check) return { outcomes, content: describe() }
  const response = await loadManifest(workspace, signal)
  if (!response.ok) {
    if (completed && check) {
      outcomes[0] = { ...completed, verificationError: response.error.message, recheck: { workspace, detail: check } }
    }
    return { outcomes, content: check ? unverified : describe(), error: response.error.message }
  }
  const manifest = response.data
  if (completed && check) {
    try {
      source = await readReceipt(completed, check, manifest, workspace, signal)
      outcomes.push({ ...source, receivedAt: formatDate(new Date(), "datetime") })
      // 模型建议的详情查询由真实回执定位，避免再按旧名称、猜测编号或列表第一条回查。
      if (plans[0]?.id === check.id) plans = plans.slice(1)
    } catch (error) {
      signal.throwIfAborted()
      const message = error instanceof Error ? error.message : "请手动查询最新结果。"
      outcomes[0] = { ...completed, verificationError: message, recheck: { workspace, detail: check } }
      return { outcomes, content: unverified, error: message }
    }
  }
  const tools = plans.map((plan) => manifest.tools.find((item) => item.id === plan.id))
  if (tools.includes(undefined)) {
    const error = plans[0]?.id === "record_create" && !tools[0]
      ? "当前项目或账号不允许新增每日记录。" : "当前范围已无法使用这个工具，请重新选择。"
    return { outcomes, content: describe(), error }
  }
  for (const [index, plan] of plans.entries()) {
    signal.throwIfAborted()
    const tool = tools[index]!
    const prior = !completed && index === 0 && pending?.tool.id === plan.id ? pending : undefined
    const picking = prior?.followUp?.key === "$row"
    const editing = picking ? undefined : prior
    const remaining = prior?.remaining.length ? prior.remaining : plans.slice(index + 1)
    const requestText = prior?.intent ?? (completed ? pending?.intent : undefined) ?? intent
    let values = { ...plan.args }
    if (picking) values = { ...prior.values }
    // 用户说出选项名称时，以页面字典的值为准，不能让模型猜测数字编号。
    let askPurpose = false
    if (tool.id === "profile_save" && (intent.includes("建设用途") || editing?.followUp?.key === "constructionPurpose")) {
      const matched = CONSTRUCTION_PURPOSE_OPTIONS.filter((item) => intent.includes(item.label))
      if (matched.length === 1) values.constructionPurpose = matched[0]!.value
      else if (matched.length > 1 || /建设用途(?:也|都|一起)?(?:更新|改|调整|换)(?:一下)?(?:[，。！？,]|$)/u.test(intent)) {
        askPurpose = true
      }
    }
    if (tool.id === "hazard_state") {
      const matched = HAZARD_STATUS_OPTIONS.filter((item) => intent.includes(item.label))
      if (matched.length === 1) values.status = Number(matched[0]!.value)
      else if (matched.length > 1) delete values.status
    }
    let target = editing?.target
    let file = editing?.file
    if (editing) {
      // 不允许补充内容时由模型悄悄切换原对象或改写审核快照。
      for (const [, key] of tool.path.matchAll(/:(\w+)/gu)) {
        if (key && editing.values[key]) values[key] = editing.values[key]
      }
      for (const key of ["tenantId", "partyId", "memberId", "projectId", "projectMemberId"]) {
        if (editing.values[key] && (tool.query[key] || key === "tenantId")) values[key] = editing.values[key]
      }
      if (tool.id.endsWith("contact_edit") && editing.followUp?.key === "projectIds" && Array.isArray(values.projectIds)) {
        const choices = editing.followUp.options
        if (choices && values.projectIds.some((id) => !choices.some((item) => item.code === id))) {
          delete values.projectIds
        }
      }
      if (tool.id === "record_create" || tool.id === "record_edit") {
        // 补填正文时，模型有时漏掉子类、填中文名称，或在正文外多包一层子类。
        const group = String(values.groupCode ?? editing.values.groupCode)
        if (group === editing.values.groupCode && !findRecordSubType(group, String(values.subType))) {
          delete values.subType
        }
      }
      if (editing.original) {
        delete values.updatedAt
        delete values.reviewVersion
        delete values.rowSnapshot
      }
      values = mergeFields(editing.values, values)
      if (Object.keys(plan.args).length) {
        delete values.confirmEnableAccount
        delete values.acknowledgeGlobalEffect
      }
    } else if (plan.continuePrevious && source?.tool.id === plan.id && tool.kind === "query") {
      values = mergeFields({ ...source.args, page: 1 }, values)
    }
    if (source?.tool.id === "archive_analyze" && tool.id === "archive_upload") file = source.file
    if (tool.id === "report_source") {
      const next = remaining[0]
      if (next?.id === "weekly_create" || next?.id === "monthly_create") {
        values.kind ??= next.id === "weekly_create" ? "weekly" : "monthly"
        values.from ??= next.args.periodStart
        values.to ??= next.args.periodEnd
      }
    }
    if (tool.id === "ledger_archive" && source?.tool.id === "ledger_records" && (index > 0 || completed || editing)) {
      if (source.args.status && source.args.status !== "approved") {
        return { outcomes, content: describe() + "台账归档只收录已通过的记录。本次查询状态不符，已停止归档。" }
      }
      for (const key of ["code", "subType", "from", "to"]) {
        const original = source.args[key]
        if (values[key] != null && original != null && values[key] !== original) {
          return { outcomes, content: describe() + "台账和归档筛选条件不一致，已停止。请重新指定范围。" }
        }
        if (original !== undefined) values[key] = original
      }
      target = manifest.ledgers.find((entry) => entry.code === values.code)?.name
    }
    if (!editing && !target && !plan.rowNumber && (tool.id === "ledger_csv" || tool.id === "ledger_archive")) {
      const matches = manifest.ledgers.filter(({ name }) =>
        intent.includes(name) || intent.includes(name.replace(/记录台账$/u, "台账")))
      if (matches.length === 1) {
        values.code = matches[0]!.code
        target = matches[0]!.name
      }
    }
    const searchField = tool.query.name ? "name" : tool.query.q ? "q" : undefined
    const connected = source && (index > 0 || completed || picking) &&
      (linksTo(source.tool, tool) || relatedDetail(source.tool, tool, manifest))
    const objectKey = Array.from(tool.path.matchAll(/:(\w+)/gu), (match) => match[1])
      .findLast((key) => key !== "pid" && key !== "code") ??
      ["ids", "id", "tenantId"].find((key) => tool.body[key])
    const supplied = objectKey && values[objectKey]
    const identifiers = Array.isArray(supplied) ? supplied : [supplied]
    // 用户明确提供编号时，不能因列表分页而错误改成当前页第一项。具体访问仍由业务接口校验。
    const explicitId = identifiers.length > 0 && identifiers.every((id) => typeof id === "string" &&
      /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(id) && requestText.includes(id))
    let reference = picking ? { ...plan, rowNumber: Number(plan.args.$row) } : plan
    if (!editing && source && connected && objectKey && !explicitId && !target && !picking) {
      const rows = resultRows(source.data)
      const multiple = rows.length > 1 || Number(asObject(source.data).total) > 1
      if (!rows.length) return { outcomes, content: describe() + "没有找到可办理的对象，后续步骤已停止。" }
      const name = plan.matchName
      const explicit = /第[一二三四五六七八九十\d]+[个条项位家份]|首条/u.test(requestText)
      const unique = name && rows.filter((row) => matchesName(row, name)).length === 1 &&
        !(Number(asObject(source.data).total) > rows.length)
      if (multiple && !(plan.rowNumber && explicit) && !unique) {
        const question = "查到多个结果，请选择本页要办理的对象。"
        const options = rows.map((row, i) => ({ code: String(i + 1), name: summary(row, i) }))
        return { outcomes, content: describe() + question, opening: {
          tool, manifest, values, source, remaining, question, intent: requestText,
          followUp: { key: "$row", label: "办理对象", question, options },
        } }
      }
      if (unique && !explicit) reference = { ...plan, rowNumber: undefined }
      if (!name && !plan.rowNumber) reference = { ...plan, rowNumber: 1 }
    }
    let resolved: Outcome | undefined
    if (plan.matchName && searchField && !plan.rowNumber && !tool.path.includes("/:code")) {
      values[searchField] ??= plan.matchName
    } else if (!editing && !target && (reference.rowNumber || reference.matchName) && source?.tool.id !== "report_source") {
      try {
        const selection = await resolveReference(
          source, { ...reference, args: values }, tool, manifest, workspace, signal,
        )
        values = selection.values
        target = selection.target
        if ("original" in selection && selection.original !== previous) resolved = selection.original
      } catch (error) {
        signal.throwIfAborted()
        const content = describe() + (error instanceof Error ? error.message : "请重新选择对象。")
        return { content, outcomes }
      }
    }
    values = initialValues(suggestedValues({ ...plan, args: values }, currentRecordTab(workspace)), manifest)
    const opening: Opening = {
      manifest, tool, values, file, target, remaining, source, intent: requestText,
      original: editing?.original, selectedNames: editing?.selectedNames,
      preparation: editing?.preparation,
    }
    if (tool.id === "ledger_archive") opening.preparation = "归档只收录所选范围内已审批通过的记录。"
    if ((tool.id === "weekly_create" || tool.id === "monthly_create") && source?.tool.id === "report_source"
      && (index > 0 || completed || editing?.preparation || plan.continuePrevious)) {
      const { kind, from, to } = source.args
      values.periodStart ??= from
      values.periodEnd ??= to
      values.action ??= "draft"
      if (tool.id !== `${kind}_create` || values.periodStart !== from || values.periodEnd !== to) {
        return { outcomes, content: describe() + "报表类型或日期与素材不一致，已停止。请按新周期重新汇总。" }
      }
      const material = asObject(source.data)
      const entries = Object.entries(asObject(material.fields)).filter(([key, value]) =>
        tool.body[key]?.type === "string" && typeof value === "string" && value.trim())
      if (!entries.length) {
        return { outcomes, content: describe() + "本期没有可汇总的已通过记录，未创建空报表。" }
      }
      if (!editing?.preparation) {
        let count = 0
        for (const [key, value] of entries) {
          if (String(values[key] ?? "").trim()) continue
          values[key] = value
          count++
        }
        opening.preparation = `根据本期已通过的每日记录填入 ${count} 个空白栏，已保留原有内容。`
        if (material.omitted) opening.preparation += `另有 ${Number(material.omitted)} 条超出字数限制，请查阅每日记录。`
      }
    }
    const prompt = editing?.followUp
    if (prompt?.options && /(?:^id|Ids?)$/u.test(prompt.key)) {
      const answer = values[prompt.key]
      const ids = Array.isArray(answer) ? answer : [answer]
      opening.selectedNames = { ...editing?.selectedNames }
      for (const choice of prompt.options) {
        if (ids.includes(choice.code)) opening.selectedNames[choice.code] = choice.name
      }
    }
    if (tool.kind === "operation") {
      // 补填时本轮的查询结果列表会重建，回查要求要跟随原待办一起保留。
      opening.verify = prior?.verify || outcomes.some((item) => item.tool.kind === "query")
      await loadOriginal(opening, workspace, signal, resolved)
      signal.throwIfAborted()
    }
    let args: Values
    try {
      if (askPurpose) {
        delete values.constructionPurpose
        throw new FieldIssue("constructionPurpose", "请选择新的建设用途")
      }
      if (tool.kind === "operation") checkDetails(opening, requestText)
      args = prepareValues(formFields(tool, values, manifest), values, manifest.labels)
      if (tool.transfer === "upload" && !file) throw new FieldIssue("$file", "请在表单中选择需要上传的文件")
      requestPath(tool, workspace, args)
    } catch (error) {
      if (tool.kind === "operation") {
        opening.followUp = await askFor(opening, error, requestText, workspace, signal)
      }
      opening.question = opening.followUp?.question ?? (error instanceof Error ? error.message : "请补充所需信息")
      return { content: describe() + `「${tool.title}」${opening.question}`, outcomes, opening }
    }
    if (tool.kind === "operation") {
      const receipt = receiptQuery(tool, args, manifest)
      opening.verify = Boolean(receipt && (opening.verify || target || (opening.preparation && source) ||
        remaining[0]?.id === receipt.id ||
        /回查|查验|核实结果|查一下结果/u.test(requestText)))
      opening.review = args
      return { content: describe() + `「${tool.title}」等待核对确认。`, outcomes, opening }
    }
    if (tool.method !== "GET" && !["archive_analyze", "archive_batch"].includes(tool.id)) {
      return { outcomes, content: describe(), error: "当前工具不支持自动查询。" }
    }
    try {
      const data = await runTool(tool, workspace, args, signal, file)
      source = { manifest, data, args, tool, file, receivedAt: formatDate(new Date(), "datetime") }
      outcomes.push(source)
    } catch (error) {
      signal.throwIfAborted()
      opening.question = error instanceof Error ? error.message : "查询失败，请核对条件"
      opening.remaining = []
      return { content: describe() + `「${tool.title}」查询失败，已停止。`, outcomes, opening }
    }
  }
  return { outcomes, content: describe() }
}

export function ReceiptCheck({ outcome }: { outcome: Outcome }) {
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(outcome.verificationError)
  const [verified, setVerified] = useState("")
  useEffect(() => () => request.current?.abort(), [])

  async function retry() {
    if (request.current || !outcome.recheck) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const { workspace, before, detail } = outcome.recheck
      let result: string | undefined
      if (detail) {
        const response = await loadManifest(workspace, controller.signal)
        if (!response.ok) throw new Error(response.error.message)
        const receipt = await readReceipt(outcome, detail, response.data, workspace, controller.signal)
        result = receipt.verification
      } else {
        result = await verifyOperation(outcome, workspace, controller.signal, before)
      }
      if (!controller.signal.aborted) {
        if (result) setVerified(result)
        else setError("没有可用于核对的查询结果")
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "回查失败")
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (verified) return <p role="status">{verified} 未重新提交或继续后续操作。</p>
  return <div className={styles.inline}>
    <p role="alert" className={styles.error}>已收到办理回执，回查未通过。{error} 请勿重复提交。</p>
    {outcome.recheck && <Button size="xs" variant="outline" type="button" disabled={busy}
      onClick={() => void retry()}>{busy ? "正在回查…" : "重新回查"}</Button>}
  </div>
}

export function ResultCard({ outcome, disabled, follow }: {
  outcome: Outcome
  disabled: boolean
  follow: (plan: BusinessPlan, label: string) => void
}) {
  const { data, manifest, tool, args } = outcome
  const result = asObject(data)
  const page = Number(result.page)
  const total = Number(result.total)
  const changePage = (next: number) => follow({ id: tool.id, args: { ...args, page: next } }, `${tool.title}第 ${next} 页`)
  return <fieldset className={`${styles.panel} ${styles.answer}`} disabled={disabled}>
    <div className={styles.inline}>
      <strong>{tool.title}</strong>
      {tool.query.page && Number.isFinite(page) && Number.isFinite(total) &&
        <Pagination page={page} total={total} pageSize={Number(result.pageSize)} onPageChange={changePage} />}
    </div>
    {outcome.receivedAt && <p className={styles.tip}>数据来源 · {tool.title} · {outcome.receivedAt} 获取</p>}
    {outcome.verificationError && <ReceiptCheck outcome={outcome} />}
    <fieldset disabled={Boolean(outcome.verificationError)}>
      <BusinessResult data={data} manifest={manifest} tool={tool} args={args}
        open={(next, values) => follow({ id: next.id, args: values }, next.title)} />
    </fieldset>
  </fieldset>
}
