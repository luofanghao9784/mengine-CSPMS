import { SearchField, formatDate } from "@lanyun/ui"
import { Pagination } from "@/components/business/pagination"
import { Button } from "@/components/ui/button"
import { OptionSelect } from "@/components/ui/select"
import { useEffect, useRef, useState, type RefObject } from "react"
import { apiRequest } from "@/lib/api/client"
import type { Connection } from "./workbench"
import { asObject, requestPath, runTool, type BusinessTool, type Manifest, type Values } from "./business-api"
import {
  currentRecordTab, initialValues, loadManifest, suggestedValues, type BusinessLocation, type Suggestion,
} from "./business-context"
import { BusinessFields, formFields, prepareValues, type Selection } from "./business-form"
import { BusinessResult, Details } from "./business-results"
import { beforeOperation, verifyOperation } from "./business-verification"
import { localAnswer } from "./business-followup"
import { ReceiptCheck, failedCount, type Opening, type Outcome } from "./business-conversation"
import styles from "./business.module.css"

interface Props {
  current?: BusinessLocation
  locations: BusinessLocation[]
  opening?: Opening
  edits?: RefObject<Opening | undefined>
  onCancel?: () => void
  onFinish?: (outcome: Outcome) => void
  onBusy?: (busy: boolean) => void
  onFailure?: () => void
  onReply?: (values: Values, label: string, file?: File) => void
  connection: Connection | null
  draft: string
  configure: () => void
}

interface Step {
  tool: BusinessTool
  values: Values
  target?: string
  file?: File
  selection?: Selection
  review?: Values
  result?: Outcome
}

function Tools({
  location, connection, configure, draft, opening, onCancel, onFinish, onBusy, onFailure, onReply, edits,
}: Props & { location: BusinessLocation }) {
  const { scope, id, title } = location
  const fileInput = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const request = useRef<AbortController | null>(null)
  const [manifest, setManifest] = useState<Manifest | undefined>(opening?.manifest)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState(draft)
  const [kind, setKind] = useState<BusinessTool["kind"]>("query")
  const [step, setStep] = useState<Step | undefined>(() => opening && {
    tool: opening.tool, values: opening.values, target: opening.target, review: opening.review, file: opening.file,
  })
  const [previous, setPrevious] = useState<Step[]>([])
  const [selectedNames, setSelectedNames] = useState<Record<string, string>>(opening?.selectedNames ?? {})
  const [hint, setHint] = useState("")
  const workspace = { scope, id }
  const tool = step?.tool

  useEffect(() => {
    const controller = new AbortController()
    if (!opening) {
      void loadManifest({ scope, id }, controller.signal).then((response) => {
        if (controller.signal.aborted) return
        if (response.ok) setManifest(response.data)
        else setError(response.error.message)
      })
    }
    return () => {
      controller.abort()
      request.current?.abort()
    }
  }, [scope, id, opening])

  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [tool, step?.result, step?.review, error])

  useEffect(() => {
    if (opening && edits && step && !previous.length) {
      edits.current = { ...opening, selectedNames, values: step.values, file: step.file, review: step.review }
    }
  }, [edits, opening, step, previous, selectedNames])

  function reset() {
    if (onCancel) return onCancel()
    setStep(undefined)
    setPrevious([])
    setError("")
    setHint("")
  }

  function open(next: BusinessTool, values: Values = {}, target?: string, selection?: Selection) {
    if (step) setPrevious([...previous, step])
    const file = step?.tool.id === "archive_analyze" && next.id === "archive_upload" ? step.file : undefined
    setStep({ tool: next, values: initialValues(values, manifest), target, file, selection })
    setError("")
    setHint("")
  }

  async function suggest() {
    if (!connection || !manifest || request.current || !search.trim()) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError("")
    setHint("")
    try {
      const recordTab = currentRecordTab(workspace)
      const response = await apiRequest<Suggestion>("/xiaomeng/chat", {
        method: "POST", signal: controller.signal, timeoutMs: 95000,
        body: { ...connection, workspace, recordTab, messages: [{ role: "user", content: search.trim() }] },
      })
      if (controller.signal.aborted) return
      if (!response.ok) return setError(response.error.message)
      const { plan, content } = response.data
      const next = manifest.tools.find((item) => item.id === plan?.id)
      if (plan && next) {
        const values = initialValues(suggestedValues(plan, recordTab), manifest)
        setStep({ tool: next, values })
        if (next.kind === "query" && next.transfer !== "upload") {
          request.current = null
          await execute(undefined, { tool: next, values })
        }
      }
      else setHint(content ?? "未找到可用工具，请调整描述或选择工具")
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  async function execute(page?: number, selected = step) {
    if (!selected || !manifest || request.current) return
    const current = selected.tool
    // 对话里手工补填后也要按最新权限、原始资料和剩余缺项重新核对。
    if (onReply && opening && !previous.length && !selected.review && current.kind === "operation") {
      onReply({}, "核对操作", selected.file)
      return
    }
    const controller = new AbortController()
    setError("")
    try {
      const fields = formFields(current, selected.values, manifest)
      const args = selected.review ?? prepareValues(fields, selected.values, manifest.labels)
      if (current.transfer === "upload" && !selected.file) throw new Error("请先选择文件")
      requestPath(current, workspace, args)
      if (current.kind === "operation" && !selected.review) {
        setStep({ ...selected, review: args })
        return
      }
      if (page !== undefined && current.kind === "query") args.page = page
      request.current = controller
      setBusy(true)
      onBusy?.(true)
      const before = current.kind === "operation"
        ? await beforeOperation(current, args, manifest, workspace, controller.signal) : undefined
      const data = await runTool(current, workspace, args, controller.signal, selected.file)
      if (controller.signal.aborted) return
      if (["record_create", "record_edit", "records_delete"].includes(current.id)) {
        window.dispatchEvent(new CustomEvent("daily-records-changed", { detail: id }))
      }
      const outcome: Outcome = {
        tool: current, manifest, data, args, file: selected.file, receivedAt: formatDate(new Date(), "datetime"),
      }
      if (current.kind === "operation") {
        // 业务接口已经成功，回查失败也要保留原回执，绝不重新提交。
        try {
          outcome.verification = await verifyOperation(outcome, workspace, controller.signal, before)
        } catch (cause) {
          if (controller.signal.aborted) return
          outcome.recheck = { workspace, before }
          outcome.verificationError = cause instanceof Error ? cause.message : "未能核对本次操作"
        }
      }
      if (controller.signal.aborted) return
      if (onFinish && !previous.length) {
        onFinish(outcome)
        return
      }
      setStep({
        ...selected, review: undefined, result: outcome,
        values: page === undefined ? selected.values : { ...selected.values, page },
      })
    } catch (cause) {
      if (controller.signal.aborted) return
      if (selected.review) setStep({ ...selected, review: undefined })
      if (request.current && !previous.length) onFailure?.()
      const message = cause instanceof Error ? cause.message : "请求失败"
      setError(selected.review && /超时|网络|fetch/iu.test(message)
        ? `${message}。请查询办理结果后再决定是否重试。` : message)
    } finally {
      request.current = null
      if (!controller.signal.aborted) {
        onBusy?.(false)
        setBusy(false)
      }
    }
  }

  const matches = (manifest?.tools ?? []).filter((item) =>
    (item.group + item.title + item.id).toLowerCase().includes(search.trim().toLowerCase()))
  const active = matches.some((item) => item.kind === kind) ? kind : matches[0]?.kind ?? kind
  const groups = new Map<string, BusinessTool[]>()
  for (const item of matches) {
    if (item.kind !== active) continue
    const group = groups.get(item.group) ?? []
    group.push(item)
    groups.set(item.group, group)
  }
  const result = asObject(step?.result?.data)
  const page = Number(result.page)
  const failures = failedCount(result)
  const back = previous.at(-1)
  const prompt = !back && !step?.review && !step?.result ? opening?.followUp : undefined
  return <>
  <div ref={scroll} className={styles.scroll} aria-busy={busy}>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {!manifest ? !error && <p role="status">正在核对权限…</p> :
      !step || !tool ? <>
        <form className={styles.ask} onSubmit={(e) => { e.preventDefault(); void suggest() }}>
          <SearchField className="min-w-0 flex-1" aria-label="搜索业务工具或描述需求" value={search} maxLength={12000}
            placeholder={connection ? "搜索工具，或告诉小梦想办什么" : "搜索工具，如周报、审批、归档"}
            disabled={busy} onChange={(e) => { setSearch(e.target.value); setHint(""); setError("") }} />
          {connection ? <Button className={styles.primary} type="submit" loading={busy} disabled={!search.trim()}>
            让小梦选
          </Button> : <Button size="xs" variant="outline" type="button" onClick={configure}>配置模型</Button>}
        </form>
        {hint && <p className={styles.tip} role="status">{hint}</p>}
        <div className={styles.tabs}>
          {(["query", "operation"] as const).map((type) => {
            const count = matches.filter((item) => item.kind === type).length
            return <button key={type} type="button" disabled={busy || !count} aria-pressed={active === type}
              onClick={() => setKind(type)}>{type === "query" ? "查询类" : "操作类"} · {count}</button>
          })}
        </div>
        {Array.from(groups, ([name, items]) => <section className={styles.group} key={name}>
          <h3>{name}</h3>
          <div className={styles.grid}>{items.map((item) => <button key={item.id} type="button"
            disabled={busy} onClick={() => open(item)}>{item.title}</button>)}</div>
        </section>)}
        {!groups.size && <p className={styles.tip}>{manifest.tools.length ?
          (connection ? "没有匹配的工具名，可以让小梦识别这句话。" : "未找到工具，请换一个关键词。") :
          "当前范围没有可用的业务工具。"}</p>}
      </> :
        <>
          <div className={styles.inline}>
            <Button size="xs" variant="outline" type="button" disabled={busy} onClick={reset}>{opening ? "取消并返回对话" : "返回工具"}</Button>
            {back && <Button size="xs" variant="outline" type="button" disabled={busy}
              onClick={() => { setPrevious(previous.slice(0, -1)); setStep(back); setError("") }}>上一步</Button>}
          </div>
          <h3>{tool.title}</h3>
          {opening && !back && <>
            {opening.question && !prompt && !error && !step.review && <p className={styles.tip} role="status">{opening.question}</p>}
            {opening.preparation && <p className={styles.tip}>{opening.preparation}</p>}
            {opening.verify && <p className={styles.tip}>确认办理后自动回查，核对本次结果。</p>}
            {opening.remaining.length > 0 && <p className={styles.tip}>完成后继续办理　{opening.remaining.map((plan) => manifest.tools.find((entry) => entry.id === plan.id)?.title).join("、")}
            </p>}
          </>}
          {step.selection && <p className={styles.tip}>正在为「{step.selection.label}」{tool.transfer === "upload" ? "上传附件" : "选择对象"}</p>}
          {step.target && <p className={styles.target}>{step.target}</p>}
          {prompt?.key === "$row" ? null : step.result ? <>
            <div className={styles.inline}>
              {failures ? <p role="alert" className={styles.error}>有 {failures} 项办理失败，请查看逐项结果</p> :
                <strong role="status">{tool.kind === "query" ? "查询完成" :
                  step.result.verificationError ? "已收到办理回执" : "办理成功"}</strong>}
              {tool.kind === "query" && <Button size="xs" variant="outline" type="button" disabled={busy}
                onClick={() => { setStep({ ...step, result: undefined }); setError("") }}>修改条件</Button>}
            </div>
            {step.result.verification && <p role="status">{step.result.verification}</p>}
            {step.result.verificationError && <ReceiptCheck outcome={step.result} />}
            {step.result.receivedAt && <p className={styles.tip}>{title} · {step.result.receivedAt} 获取</p>}
            {Number.isFinite(page) && result.total !== undefined && tool.query.page &&
              <fieldset disabled={busy}>
                <Pagination page={page} total={Number(result.total)} pageSize={Number(result.pageSize)}
                  onPageChange={(next) => void execute(next)} />
              </fieldset>}
            <fieldset disabled={busy || Boolean(step.result.verificationError)}>
              <BusinessResult key={page || 0} data={step.result.data} tool={tool} args={step.result.args}
                manifest={manifest} open={open} pickSource={back?.tool.id}
                pick={step.selection && ((selected, name) => {
                  setSelectedNames(names => ({ ...names, [selected]: name }))
                  setPrevious(previous.slice(0, -1))
                  setError("")
                  step.selection?.accept(selected)
                })} />
            </fieldset>
          </> : step.review ? <>
            <p className={styles.warning}>即将在「{title}」执行{tool.title}。请核对对象和内容，确认后会更改系统数据。</p>
            {step.file && <p>文件　{step.file.name}（{step.file.size} 字节）</p>}
            {Object.entries(selectedNames).map(([id, name]) => {
              const selected = Object.values(step.review!).some((value) => value === id || (Array.isArray(value) && value.includes(id)))
              return selected && <p key={id} className={styles.target}>{name}</p>
            })}
            <Details value={step.review} manifest={manifest} source={tool.id} />
            <div className={styles.actions}>
              <Button size="xs" variant="outline" type="button" disabled={busy}
                onClick={() => setStep({ ...step, review: undefined })}>返回修改</Button>
              <Button type="button" className={styles.primary} loading={busy} onClick={() => void execute()}>
                确认执行<span aria-hidden="true"> · {tool.title}</span>
              </Button>
            </div>
          </> :
            <form key={tool.id} onSubmit={(e) => { e.preventDefault(); void execute() }} autoComplete="off">
              <fieldset disabled={busy}>
                <BusinessFields tool={tool} values={step.values} manifest={manifest} fields={formFields(tool, step.values, manifest)}
                  locked={back ? undefined : opening?.values} selectedNames={selectedNames}
                  choose={(next, args, selection) => open(next, args, undefined, selection)}
                  projectId={scope === "project" ? id : undefined} change={(values) => setStep({ ...step, values })} />
                {tool.transfer === "upload" && <label className={styles.full}>选择文件 *
                  <input ref={fileInput} className={styles.input} type="file" onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file && prompt?.key === "$file" && onReply) onReply({}, "已选择本地文件", file)
                    else setStep({ ...step, file })
                  }} />
                  {step.file && <span>已选　{step.file.name}</span>}
                </label>}
                <div className={styles.actions}>
                  <Button type="submit" className={styles.primary} loading={busy}>
                    {tool.kind === "operation" ? "核对操作" : "执行查询"}
                  </Button>
                </div>
              </fieldset>
            </form>}
        </>}
  </div>
  {prompt && onReply && <div className={styles.followUp}>
    <p role="status">{opening?.question}</p>
    {prompt.key === "$file" && <Button size="xs" variant="outline" type="button" disabled={busy}
      onClick={() => fileInput.current?.click()}>选择本地文件</Button>}
    {Boolean(prompt.options?.length) && <div className={styles.links}>
      {prompt.options?.map((item, index) => (
        <button key={item.code} type="button" disabled={busy} onClick={() => {
          const values = localAnswer(prompt, item.name, item)
          if (values) onReply(values, `已选择${prompt.label}`)
        }}>{index + 1}. {item.name}</button>
      ))}
    </div>}
  </div>}
  </>
}

export default function BusinessPanel(props: Props) {
  const { current, locations, opening } = props
  const [chosen, setChosen] = useState<string>()
  const location = chosen ? locations.find((item) => (item.id ?? item.scope) === chosen) : current
  if (!location) return <p>当前页面没有可用的业务权限，请先进入有权访问的公司或项目。</p>
  return <section className={styles.panel} aria-label="小梦业务工具">
    <OptionSelect
      className="w-full" disabled={Boolean(opening)} aria-label="业务范围"
      value={location.id ?? location.scope} onValueChange={setChosen}
      options={locations.map((item) => ({ value: item.id ?? item.scope, label: item.title }))}
    />
    <Tools key={location.id ?? location.scope} location={location} {...props} opening={chosen ? undefined : opening} />
  </section>
}
