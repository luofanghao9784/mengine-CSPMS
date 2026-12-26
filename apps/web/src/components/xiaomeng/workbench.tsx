import { OptionSelect } from "@/components/ui/select"
import { AiThinking, Field, Toast, toast, formatDate } from "@lanyun/ui"
import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { ArrowUp, History, LockKeyhole, Plus, Settings2, Square, Trash2 } from "lucide-react"
import { findRecordSubType } from "../daily-records/catalog"
import { apiRequest } from "@/lib/api/client"
import {
  currentRecordTab, requestsRecordForm, useBusinessLocations, type BusinessPlan, type Suggestion,
} from "./business-context"
import type { Opening, Outcome } from "./business-conversation"
import { ConfirmAction } from "./confirm-action"
import { WorkbenchAvatar } from "./workbench-avatar"
import styles from "./workbench.module.css"

function loadOpenUI() {
  // 关闭开发版自动挂载的调试面板，避免从外部 CDN 加载脚本。
  if (import.meta.env.DEV) Reflect.set(globalThis, Symbol.for("openui.devtools.autoMount"), true)
  return import("./openui")
}

const ResultCard = lazy(async () => ({ default: (await import("./business-conversation")).ResultCard }))
const BusinessPanel = lazy(() => import("./business-panel"))
const OpenUIReply = lazy(async () => ({ default: (await loadOpenUI()).OpenUIReply }))
const OpenUIDemo = lazy(async () => ({ default: (await loadOpenUI()).OpenUIDemo }))

const providers = {
  deepseek: { name: "DeepSeek", model: "deepseek-flash" },
  openai: { name: "OpenAI", model: "gpt-4.1-mini" },
}

export interface Connection {
  provider: keyof typeof providers
  model: string
  apiKey: string
}

interface Message {
  context: string
  role: "user" | "assistant"
  content: string
  outcomes?: Outcome[]
  localReply?: string
  generated?: boolean
  generatedAt?: string
}

interface Chat {
  id: number
  messages: Message[]
  draft: string
}

function ModelSettings({ current, onSave, onCancel }: {
  current: Connection | null
  onSave: (value: Connection | null) => void
  onCancel: () => void
}) {
  const [removing, setRemoving] = useState(false)
  const [form, setForm] = useState<Connection>(current ?? {
    provider: "deepseek", model: providers.deepseek.model, apiKey: "",
  })
  return (
    <form className={styles.settings} autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        onSave({ ...form, model: form.model.trim(), apiKey: form.apiKey.trim() })
      }}>
      <h2><Settings2 size={19} />模型设置</h2>
      <label>服务商
        <OptionSelect
          className="w-full" aria-label="服务商" value={form.provider}
          options={[{ value: "deepseek", label: "DeepSeek" }, { value: "openai", label: "OpenAI" }]}
          onValueChange={(value) => {
            const provider = value as Connection["provider"]
            setForm({ provider, model: providers[provider].model, apiKey: "" })
          }}
        />
      </label>
      <label>模型名称
        <Field value={form.model} required pattern="[\w.\-]{1,100}"
          onChange={(event) => setForm({ ...form, model: event.target.value })} />
      </label>
      <label>API 密钥
        <Field type="password" autoComplete="off" value={form.apiKey}
          required minLength={12} maxLength={512} pattern="[!-~]+"
          onChange={(event) => setForm({ ...form, apiKey: event.target.value })} />
      </label>
      <div className={styles.privacy}>
        <LockKeyhole size={16} aria-hidden="true" />
        <p>对话会向 {providers[form.provider].name} 发送密钥、当前范围内最近 10 轮对话、授权工具定义、当前记录分类及上一步工具、待补状态和本页条数。「让小梦选」仅使用本次输入。不会自动发送业务结果或附件。关闭浮窗或刷新后清除本地密钥和会话。</p>
      </div>
      <div className={styles.actions}>
        {current && <button className={styles.danger} type="button" onClick={() => setRemoving(true)}>移除密钥</button>}
        {removing && <ConfirmAction title="移除模型密钥？" action="确认移除"
          description="移除后保留本窗口的会话，使用模型前需要重新填写密钥。"
          onCancel={() => setRemoving(false)} onConfirm={() => onSave(null)} />}
        <button type="button" onClick={onCancel}>取消</button>
        <button type="submit" className={styles.primary}>保存设置</button>
      </div>
    </form>
  )
}

export function AiWorkbench() {
  const locations = useBusinessLocations()
  const [connection, setConnection] = useState<Connection | null>(null)
  const scope = locations.current
  // 切换业务范围时卸载请求、表单和聊天草稿。模型设置只在同一登录窗口内复用。
  return <ScopedWorkbench key={locations.scopeKey ?? (scope ? `${scope.scope}/${scope.id ?? ""}` : "chat")}
    {...locations} connection={connection} setConnection={setConnection} />
}

function ScopedWorkbench({ locations, current, connection, setConnection }: ReturnType<typeof useBusinessLocations> & {
  connection: Connection | null
  setConnection: (value: Connection | null) => void
}) {
  const [deleting, setDeleting] = useState<number>()
  const context = current ? `${current.scope}/${current.id ?? ""}` : "chat"
  const [opening, setOpening] = useState<(Opening & { context: string; step: number })>()
  const edits = useRef<Opening | undefined>(undefined)
  const [executing, setExecuting] = useState(false)
  const nextStep = useRef(0)
  const [panel, setPanel] = useState<"chat" | "settings" | "history" | "demo" | "tools">("chat")
  const [chats, setChats] = useState<Chat[]>([{ id: 0, messages: [], draft: "" }])
  const [active, setActive] = useState(0)
  const chat = chats.find((item) => item.id === active)!
  const [pending, setPending] = useState("")
  const root = useRef<HTMLDivElement>(null)
  const [popupNotice, setPopupNotice] = useState("")

  function setNotice(message: string) {
    // 独立窗口不在主页面的通知层中，提示跟随对话区显示。
    if (!message || root.current?.ownerDocument !== document) {
      setPopupNotice(message)
      return
    }
    toast(message, { tone: message.includes("失败") ? "error" : "success" })
  }
  const [error, setError] = useState("")
  const request = useRef<AbortController | null>(null)
  const thread = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const busy = Boolean(pending) || executing
  const form = opening?.context === context ? opening : undefined
  const history = chat.messages.filter((message) => message.context === context)
  const last = history.findLast((message) => message.outcomes?.length)?.outcomes?.at(-1)

  useEffect(() => {
    setOpening(undefined)
    edits.current = undefined
    setError("")
    setExecuting(false)
    return () => request.current?.abort()
  }, [context])
  useEffect(() => {
    if (!popupNotice) return
    const timer = window.setTimeout(() => setPopupNotice(""), 2400)
    return () => window.clearTimeout(timer)
  }, [popupNotice])
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [active, chat.messages, pending, panel, error])

  function update(changes: Partial<Chat>) {
    setChats((previous) => previous.map((item) => item.id === active ? { ...item, ...changes } : item))
  }

  function showPanel(next: typeof panel) {
    setDeleting(undefined)
    setOpening(undefined)
    setNotice("")
    setPanel(next)
  }

  function openChat(id: number) {
    setActive(id)
    requestAnimationFrame(() => input.current?.focus())
    showPanel("chat")
    setError("")
  }

  function newChat() {
    const blank = chats.find((item) => !item.messages.length && !item.draft)
    if (blank) return openChat(blank.id)
    const id = Date.now()
    setChats([{ id, messages: [], draft: "" }, ...chats])
    openChat(id)
  }

  function cancelForm() {
    edits.current = undefined
    setOpening(undefined)
    setError("")
    const prior = chat.messages.at(-1)!
    update({ draft: "", messages: [...chat.messages.slice(0, -1), {
      ...prior, generated: false, content: "已取消待办及后续步骤。",
    }] })
  }

  async function send(direct?: BusinessPlan, label?: string, completed?: Outcome, file?: File) {
    const text = label ?? chat.draft.trim()
    if (!text || request.current || (executing && !completed)) return
    const workspace = current && { scope: current.scope, id: current.id }
    const recordTab = currentRecordTab(workspace)
    const openRecord = !direct && !completed && requestsRecordForm(text, !!recordTab)
    const editing = form ? edits.current ?? form : undefined
    if (editing && file) editing.file = file
    const page = last?.args.page ?? 1
    if (!direct && !completed && !editing && last?.tool.query.page && /^(?:下|上)一页[。！]?$/u.test(text)) {
      const next = Number(page) + (text.startsWith("下") ? 1 : -1)
      const data = last.data as { total?: number; pageSize?: number }
      if (next < 1 || (next - 1) * Number(data?.pageSize) >= Number(data?.total)) {
        return setError("已经到达本次查询的首页或末页。")
      }
      direct = { id: last.tool.id, args: { ...last.args, page: next } }
    }
    if (openRecord && workspace?.scope !== "project") {
      setError("请先进入要填报的项目，再填写每日记录。")
      return
    }
    if (form && !completed && !direct && /^(?:取消|停止|算了|不要了|不办了|取消办理)[。！]?$/u.test(text)) {
      cancelForm()
      return
    }
    if (editing && !completed && !direct && !openRecord) {
      if (/^(?:确认|确认执行|确定|同意|执行|提交|保存|好的)[。！]?$/u.test(text)) {
        setError(editing.review ? "请核对后点击「确认执行」。" : "还有待补充的信息，请先回答当前问题。")
        return
      }
      if (editing.followUp && !editing.review) {
        try {
          const { localAnswer } = await import("./business-followup")
          if (request.current || edits.current !== editing) return
          const args = localAnswer(editing.followUp, text)
          if (args) direct = { id: editing.tool.id, args }
          else if (editing.followUp.key === "$file" && !editing.file && !connection) {
            return setError("请点击「选择本地文件」添加附件。")
          }
        } catch (cause) {
          return setError(cause instanceof Error ? cause.message : "请核对所选内容。")
        }
      }
    }
    if (!direct && !completed && !openRecord && !connection) {
      setPanel("settings")
      return
    }
    const controller = new AbortController()
    request.current = controller
    setNotice("")
    setPending(text)
    setError("")
    if (completed) {
      // 本步已经成功。先撤下确认按钮并保留回执，即使后续查询被取消也不能再次提交它。
      setOpening(undefined)
      edits.current = undefined
      const prior = chat.messages.at(-1)!
      const receipt = completed.tool.kind === "query" ? "查询完成" : "已收到办理结果"
      update({ messages: [...chat.messages.slice(0, -1), {
        ...prior, generated: false, content: `「${completed.tool.title}」${receipt}。`, outcomes: [...prior.outcomes ?? [], completed],
      }] })
    }
    const question: Message = { role: "user", content: text, context }
    if (direct && editing?.followUp) question.localReply = `已在本地补充${editing.followUp.label}。`
    try {
      let suggestion: Suggestion
      if (completed) {
        suggestion = { nextPlans: form?.remaining ?? [] }
      } else if (direct) {
        suggestion = { plan: direct }
      } else if (openRecord) {
        suggestion = { plan: { id: "record_create", args: {} } }
      } else {
        // 同一会话可以切换项目。只给模型当前范围的问答，不转发范围标识、业务结果和表单值。
        const previous = editing ? { id: editing.tool.id, pending: true, count: 0 } : last && {
          id: last.tool.id, pending: false, count: (await import("./business-conversation")).resultRows(last.data).length,
        }
        const messages = [...history.slice(-20), question].map((message) => ({
          role: message.role, content: message.localReply ?? message.content,
        }))
        const groupCode = editing?.values.groupCode
        const subType = editing?.values.subType
        const activeTab = (editing?.tool.id === "record_create" || editing?.tool.id === "record_edit") &&
          typeof groupCode === "string" && typeof subType === "string" && findRecordSubType(groupCode, subType)
          ? { groupCode, subType } : recordTab
        const result = await apiRequest<Suggestion>("/xiaomeng/chat", {
          method: "POST",
          body: { ...connection, mode: "conversation", workspace, recordTab: activeTab, messages, previous },
          signal: controller.signal,
          timeoutMs: 95000,
        })
        if (controller.signal.aborted) return
        if (!result.ok) return setError(result.error.message)
        suggestion = result.data
      }
      let content = suggestion.content
      let outcomes: Outcome[] | undefined
      if ((suggestion.plan || completed) && workspace) {
        const { advance } = await import("./business-conversation")
        const plans = suggestion.plan ? [suggestion.plan, ...suggestion.nextPlans ?? []] : suggestion.nextPlans ?? []
        const reply = await advance(workspace, plans, controller.signal, last, openRecord ? undefined : editing, completed, text)
        if (controller.signal.aborted) return
        if (reply.error) {
          if (!reply.outcomes.some((outcome) => outcome.verificationError)) setError(reply.error)
          if (!reply.outcomes.length) {
            edits.current = undefined
            setOpening(undefined)
            return
          }
        }
        edits.current = reply.opening
        setOpening(reply.opening && { ...reply.opening, context, step: ++nextStep.current })
        outcomes = reply.outcomes
        content = reply.content
      }
      if (suggestion.content && form) {
        if (form.review) setNotice(suggestion.content)
        else setOpening({ ...form, question: suggestion.content })
      }
      if (!content) return setError("没有收到有效的回复，请重新描述需求。")
      const answer: Message = {
        role: "assistant", content, context, outcomes,
        generated: !outcomes && Boolean(suggestion.content),
        generatedAt: formatDate(new Date(), "datetime"),
      }
      if (completed) {
        // 确认按钮只补全本轮回复，保持交替的对话结构，也不把业务字段发给模型。
        const prior = chat.messages.at(-1)
        answer.outcomes = [...prior?.outcomes ?? [], ...outcomes ?? []]
        update({ messages: [...chat.messages.slice(0, -1), answer] })
      } else {
        update({ messages: [...chat.messages, question, answer], draft: "" })
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      setError(cause instanceof Error ? cause.message : "请求失败，请检查网络。")
    } finally {
      request.current = null
      setPending("")
      if (!controller.signal.aborted) requestAnimationFrame(() => input.current?.focus())
    }
  }

  return (
    <div ref={root} className={styles.columns} data-xm-mode={busy ? "think" : "idle"}>
      <section className={styles.center} aria-label="小梦对话区">
        <div className={styles.nav}>
          <button type="button" disabled={busy} onClick={newChat}>
            <Plus size={15} />新对话
          </button>
          <button type="button" disabled={busy} aria-pressed={panel === "history"}
            onClick={() => showPanel(panel === "history" ? "chat" : "history")}>
            <History size={15} />{panel === "history" ? "返回对话" : "会话记录"}
          </button>
          <button type="button" disabled={busy} aria-pressed={panel === "tools"}
            onClick={() => showPanel(panel === "tools" ? "chat" : "tools")}>
            {panel === "tools" ? "返回对话" : "业务工具"}
          </button>
          <button className="ml-auto min-w-0" type="button" data-hint="模型设置" aria-label="模型设置" aria-pressed={panel === "settings"}
            disabled={busy} onClick={() => showPanel(panel === "settings" ? "chat" : "settings")}>
            <Settings2 size={15} /><span className="truncate">{connection?.model ?? "模型设置"}</span>
          </button>
        </div>
        {panel === "chat" && current && (
          <p className="truncate px-4 py-1 ly-footnote text-muted-foreground" title={current.title}>当前范围 · {current.title}</p>
        )}
        {popupNotice && <div className={styles.notice}><Toast tone={popupNotice.includes("失败") ? "error" : "success"}>{popupNotice}</Toast></div>}
        <div className={styles.chat} data-panel={panel}>
          {panel === "tools" ? (
            <Suspense fallback={<p className="m-auto">正在加载业务工具…</p>}>
              <BusinessPanel key={context} current={current} locations={locations}
                connection={connection} draft={chat.draft} configure={() => showPanel("settings")} />
            </Suspense>
          ) : panel === "demo" ? (
            <Suspense fallback={<p className="m-auto">正在加载示例…</p>}>
              <OpenUIDemo onBack={() => showPanel("chat")} />
            </Suspense>
          ) : panel === "settings" ? (
            <ModelSettings current={connection} onCancel={() => setPanel("chat")} onSave={(next) => {
              setConnection(next)
              setNotice(next ? "模型设置已保存" : "密钥已移除")
              setError("")
              setPanel("chat")
            }} />
          ) : panel === "history" ? (
            <div className={styles.history}>
              {deleting !== undefined && <ConfirmAction title="删除这条会话？" action="确认删除"
                description="会话和未发送的草稿将一并清除，已提交的业务操作不会撤销。"
                onCancel={() => setDeleting(undefined)}
                onConfirm={() => {
                  const rest = chats.filter((item) => item.id !== deleting)
                  if (!rest.length) rest.push({ id: 0, messages: [], draft: "" })
                  setChats(rest)
                  if (active === deleting) openChat(rest[0]!.id)
                  setDeleting(undefined)
                  setNotice("会话已删除")
                }} />}
              {chats.map((item) => (
                <div key={item.id} data-current={item.id === active}>
                  <button aria-current={item.id === active} className="min-w-0 flex-1 truncate text-left" type="button" onClick={() => openChat(item.id)}>
                    {item.messages[0]?.content ?? (item.draft || "新对话")}
                  </button>
                  <button type="button" aria-label="删除会话" data-hint="删除会话" className={styles.danger} onClick={() => setDeleting(item.id)}><Trash2 size={15} /></button>
                </div>
              ))}
            </div>
          ) : (
            <>
              {form && current ? (
                <fieldset disabled={Boolean(pending)} className="min-h-0 min-w-0 flex-1">
                  <Suspense fallback={<p role="status">正在核对表单…</p>}>
                    <BusinessPanel key={form.step} current={current} locations={[current]}
                      opening={form} edits={edits} connection={connection} draft="" configure={() => setPanel("settings")}
                      onCancel={cancelForm} onBusy={setExecuting}
                      onReply={(args, label, file) => void send({ id: form.tool.id, args }, label, undefined, file)}
                      onFailure={() => {
                        if (!form.remaining.length) return
                        setOpening({ ...form, remaining: [] })
                        setNotice("办理失败，已停止后续步骤")
                      }}
                      onFinish={(outcome) => void send(undefined, outcome.tool.title, outcome)} />
                  </Suspense>
                </fieldset>
              ) : !history.length && !busy ? (
                <div className={styles.welcome}>
                  <WorkbenchAvatar mode="idle" />
                  <h2 className={styles.hello}>你好，我是小梦</h2>
                  <p className={styles.helloSub}>直接告诉我想查什么、办什么，也可以从「业务工具」中选择。</p>
                  <button type="button" className={styles.setup} onClick={() => showPanel("demo")}>试用 OpenUI</button>
                  {!connection && <button type="button" className={styles.setup} onClick={() => showPanel("settings")}>
                    设置模型后开始对话
                  </button>}
                </div>
              ) : (
                <div ref={thread} role="log" aria-label="对话内容" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                  <div className="mx-auto max-w-3xl space-y-4 whitespace-pre-wrap ly-body leading-6 [overflow-wrap:anywhere]">
                    {history.map((message, index) => message.role === "user" ? (
                      <p key={index} className={`${styles.mine} ml-auto w-fit max-w-[86%] rounded-2xl px-4 py-2`}>{message.content}</p>
                    ) : <div key={index} className="space-y-2">
                      {message.generated && <p className={styles.source}>AI 生成 · 依据本次对话 · {message.generatedAt}</p>}
                      {/^\s*root\s*=/mu.test(message.content) ? (
                        <Suspense fallback={<p>正在生成卡片…</p>}>
                          <OpenUIReply content={message.content} />
                        </Suspense>
                      ) : <p>{message.content}</p>}
                      {message.outcomes?.map((outcome, i) => <Suspense key={i} fallback={<p>正在展示结果…</p>}>
                        <ResultCard outcome={outcome} disabled={busy} follow={(plan, title) => void send(plan, title)} />
                      </Suspense>)}
                    </div>)}
                    {busy && <>
                      <p className={`${styles.mine} ml-auto w-fit max-w-[86%] rounded-2xl px-4 py-2`}>{pending}</p>
                      <AiThinking>小梦正在思考…</AiThinking>
                    </>}
                  </div>
                </div>
              )}
              <div className={styles.composer}>
                {form && history.at(-1)?.outcomes?.map((outcome, index) =>
                  <details key={index} className="max-h-40 overflow-auto px-2 pb-2 ly-body">
                    <summary className="cursor-pointer">已完成 · {outcome.tool.title}</summary>
                    <Suspense fallback={<p>正在展示结果…</p>}>
                      <ResultCard outcome={outcome} disabled follow={(plan, title) => void send(plan, title)} />
                    </Suspense>
                  </details>)}
                {error && <p role="alert" className="mb-2 rounded-lg px-3 py-2">{error}</p>}
                <form className={styles.composerBox} onSubmit={(event) => { event.preventDefault(); void send() }}>
                  <textarea ref={input} aria-label="发送给小梦" placeholder={form?.followUp?.options?.length ? "输入选项名称或序号…" : form ? "继续补充或修改信息…" : "给小梦发消息…"} maxLength={6000}
                    className="block max-h-32 min-h-16 w-full resize-none p-3 ly-body leading-6 outline-none [field-sizing:content]"
                    disabled={busy} value={busy ? "" : chat.draft} onChange={(event) => update({ draft: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                        event.preventDefault()
                        void send()
                      }
                    }} />
                  <div className="flex items-center justify-between px-3 pb-2">
                    <span className="ly-footnote text-muted-foreground">Shift + Enter 换行</span>
                    {executing ? <span role="status">正在办理…</span> : busy ? (
                      <button key="stop" type="button" className={styles.send} data-stop="" aria-label="停止生成"
                        onClick={(event) => {
                          event.preventDefault()
                          request.current?.abort()
                          setNotice("已停止生成，草稿已保留")
                        }}><Square size={13} /></button>
                    ) : (
                      <button key="send" type="submit" className={styles.send} aria-label="发送" disabled={!chat.draft.trim()}>
                        <ArrowUp size={18} />
                      </button>
                    )}
                  </div>
                </form>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
