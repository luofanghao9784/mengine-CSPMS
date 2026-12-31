import { toast } from "@lanyun/ui"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { apiRequest } from "@/lib/api/client"
import { DAILY_RECORD_GROUPS, recordGroupLabel } from "./catalog"
import { DailyRecordsPage } from "./daily-records-page"
import type { DailyRecordsApi } from "./types"

vi.mock("@/lib/api/client", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/api/client")>(),
  apiRequest: vi.fn(),
}))

vi.mock("@lanyun/ui", async importOriginal => ({
  ...await importOriginal<typeof import("@lanyun/ui")>(),
  toast: vi.fn(),
}))

const ask = vi.mocked(apiRequest)
const permissions = new Set(["project.record.create", "project.record.view"])
const original = Object.getOwnPropertyDescriptor(navigator, "mediaDevices")
const suggestion = {
  polishedText: "测试-三楼检查模板，发现松动，要求立即加固。",
  content: {
    inspectionPart: "测试-三楼", workName: "测试-模板安装", inspectionContent: "测试-检查模板",
    issues: "测试-模板松动", rectification: "测试-立即加固",
  },
}

function mockMic(getUserMedia?: () => Promise<MediaStream>) {
  const release = vi.fn()
  const media = { getTracks: () => [{ stop: release }] }
  const get = vi.fn(getUserMedia ?? (() => Promise.resolve(media)))
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: get } })
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported = (type: string) => type === "audio/webm;codecs=opus"
    state = "inactive"
    ondataavailable?: (event: { data: Blob }) => void
    onstop?: () => void
    start() { this.state = "recording" }
    stop() {
      this.state = "inactive"
      this.ondataavailable?.({ data: new Blob(["fake-test-recording"]) })
      this.onstop?.()
    }
  })
  return { get, release }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  ask.mockReset()
  vi.mocked(toast).mockReset()
  if (original) Object.defineProperty(navigator, "mediaDevices", original)
  else Reflect.deleteProperty(navigator, "mediaDevices")
  window.history.replaceState({}, "", "/")
})

function page(group = "inspection", subType = "quality", access = permissions) {
  window.history.replaceState({}, "", "/?group=" + group + "&subType=" + subType)
  const api: DailyRecordsApi = {
    list: vi.fn().mockResolvedValue({ ok: true, data: { items: [], total: 0, page: 1, pageSize: 10 } }),
    create: vi.fn().mockResolvedValue({ ok: true, data: { status: "draft" } }),
    batchDelete: vi.fn(), update: vi.fn(),
  }
  const view = render(<DailyRecordsPage permissions={access} projectId="test-project" api={api} />)
  return { ...view, api }
}

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

const pointer = { pointerId: 11, button: 0, clientX: 25, clientY: 20, isPrimary: true }
const press = () => fireEvent.pointerDown(button("智能语音填表"), pointer)

const recording = () => waitFor(() => expect(button("智能语音填表")).toHaveAttribute("aria-pressed", "true"))

async function record() {
  press()
  await recording()
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1600)
  fireEvent.pointerUp(button("智能语音填表"), pointer)
  now.mockRestore()
}

function open(group?: string, code?: string) {
  const view = page(group, code)
  fireEvent.click(button("添加记录"))
  return view
}

describe("每日记录智能语音填表", () => {
  const forms = DAILY_RECORD_GROUPS.flatMap(group => group.subTypes.map(item => [group.code, item.code, item.label] as const))
  it.each(forms)("%s.%s 的新建表单底部提供录音，不预先申请权限", async (group, code, label) => {
    const mic = mockMic()
    if (code === "construction_payment") ask.mockResolvedValueOnce({ ok: true, data: { items: [], total: 0 } })
    open(group, code)
    const form = within(await screen.findByRole("dialog", { name: "添加记录" }))
    const micButton = form.getByRole("button", { name: "智能语音填表" })
    expect(micButton).toBeEnabled()
    expect(micButton.closest('[data-slot="dialog-footer"]')).toBe(button("暂存").parentElement)
    expect(form.queryByText("按住语音填表")).not.toBeInTheDocument()
    expect(form.queryByRole("button", { name: "文字描述" })).not.toBeInTheDocument()
    expect(form.getByText(label + " · " + recordGroupLabel(group))).toBeInTheDocument()
    expect(mic.get).not.toHaveBeenCalled()
  })

  it("连续口述逐项勾选，保留手工选择，允许更正较早的自动选项", async () => {
    mockMic()
    open("inspection", "hazard")
    const radio = (name: string) => screen.getByRole("radio", { name })
    const speak = async (index: number, answer: string) => {
      const inspectionItems = Array.from({ length: 16 }, (_, i) => i === index ? answer : null)
      ask.mockResolvedValueOnce({ ok: true, data: { polishedText: "测试-巡视。", content: { inspectionItems } } })
      await record()
      await waitFor(() => expect(radio(answer)).toBeChecked())
    }
    fireEvent.click(await screen.findByRole("radio", { name: "不具备" }))
    await speak(2, "未在岗")
    await speak(3, "已交底")
    await speak(2, "在岗履职")
    expect(radio("未在岗")).not.toBeChecked()
    expect(radio("不具备")).toBeChecked()
    expect(radio("已交底")).toBeChecked()
  })

  it("指定审查行时只填写已有行的结果，保留手填内容", async () => {
    mockMic()
    open("review", "company_qualification")
    fireEvent.click(await screen.findByRole("button", { name: "添加审查项" }))
    change(/^审查项$/u, "测试-证书")
    ask.mockResolvedValueOnce({ ok: true, data: {
      polishedText: "第一行不符合。", content: {}, rowChoices: { 1: "nonconform", 2: "conform" },
    } })
    await record()
    await waitFor(() => expect(screen.getByRole("radio", { name: "不符合" })).toBeChecked())
    expect(screen.getByLabelText("审查项")).toHaveValue("测试-证书")
    expect(screen.getAllByRole("radiogroup", { name: "结果" })).toHaveLength(1)
  })

  it("语音改填写日期，后续录音和暂存使用新日期，不混入业务内容", async () => {
    mockMic()
    const { api } = open()
    change(/填写日期/u, "2026-12-01")
    ask.mockResolvedValueOnce({ ok: true, data: {
      polishedText: "填写日期：2026-12-02。", content: {}, timeEdits: { recordDate: "2026-12-02" },
    } })
    await record()
    await waitFor(() => expect(screen.getByLabelText(/填写日期/u)).toHaveValue("2026-12-02"))
    expect(api.create).not.toHaveBeenCalled()
    ask.mockResolvedValueOnce({ ok: true, data: suggestion })
    await record()
    await waitFor(() => expect(button("暂存")).toBeEnabled())
    expect(ask.mock.calls[1]?.[1]?.body).toMatchObject({ recordDate: "2026-12-02" })
    fireEvent.click(button("暂存"))
    await waitFor(() => expect(api.create).toHaveBeenCalledWith("test-project", expect.objectContaining({
      recordDate: "2026-12-02", action: "draft", content: suggestion.content,
    })))
  })

  it("手动换日期时取消旧识别，不能被迟到的日期覆盖", async () => {
    mockMic()
    open()
    let resolve!: () => void
    ask.mockImplementationOnce(() => new Promise(done => { resolve = () => done({ ok: true, data: {
      ...suggestion, timeEdits: { recordDate: "2026-12-03" },
    } }) }))
    await record()
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    change(/填写日期/u, "2026-12-04")
    await act(async () => resolve())
    expect(screen.getByLabelText(/填写日期/u)).toHaveValue("2026-12-04")
    expect(screen.getByLabelText(/主要巡查内容/u)).toHaveValue("")
  })

  it("语音设置、修改及清空提醒时间，不覆盖随后手填的时间", async () => {
    mockMic()
    open()
    const input = await screen.findByLabelText(/提醒时间设置/u)
    const speak = async (time: string, expected: string) => {
      const data = time ? { content: { reminderTime: time }, timeEdits: { clockOnly: ["reminderTime"] } }
        : { content: {}, timeEdits: { clear: ["reminderTime"] } }
      ask.mockResolvedValueOnce({ ok: true, data: { ...data, polishedText: "测试-提醒。" } })
      await record()
      await waitFor(() => expect(button("智能语音填表")).toHaveAttribute("data-phase", "idle"))
      expect(input).toHaveValue(expected.replace("T", " "))
    }
    await speak("2027-01-01T09:00", "2027-01-01T09:00")
    await speak("2026-12-31T11:30", "2027-01-01T11:30")
    await speak("", "")
    fireEvent.change(input, { target: { value: "2027-01-03T12:00" } })
    await speak("", "2027-01-03T12:00")
  })

  it("只读账号无录音入口", async () => {
    const mic = mockMic()
    const { api } = page("inspection", "quality", new Set(["project.record.view"]))
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("button", { name: "添加记录" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "智能语音填表" })).not.toBeInTheDocument()
    expect(mic.get).not.toHaveBeenCalled()
  })

  it("录音自动填入空白项，识别期间和之后的手动修改都保留，点击暂存后才写入", async () => {
    const mic = mockMic()
    const { api } = open()
    change(/填写日期/u, "2026-12-01")
    change(/施工工作名称/u, "测试-手填工作")
    let resolve!: () => void
    ask.mockImplementationOnce(() => new Promise(done => { resolve = () => done({ ok: true, data: suggestion }) }))
    press()
    await recording()
    expect(button("智能语音填表")).toHaveAttribute("aria-pressed", "true")
    expect(ask).not.toHaveBeenCalled()
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1600)
    fireEvent.pointerUp(button("智能语音填表"), pointer)
    now.mockRestore()
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    expect(mic.release).toHaveBeenCalledTimes(1)
    expect(button("暂存")).toBeDisabled()
    expect(button("提交审批")).toBeDisabled()
    expect(ask.mock.calls[0]?.[0]).toBe("/projects/test-project/daily-records/voice-fill")
    expect(ask.mock.calls[0]?.[1]?.body).toEqual({
      groupCode: "inspection", subType: "quality", recordDate: "2026-12-01", audio: btoa("fake-test-recording"),
    })
    change(/巡查部位/u, "测试-手改部位")
    await act(async () => resolve())
    expect(button("智能语音填表")).toBeEnabled()
    expect(screen.getByLabelText(/整改要求/u)).toHaveValue(suggestion.content.rectification)
    expect(screen.getByLabelText(/存在问题及处理情况/u)).toHaveValue(suggestion.content.issues)
    expect(screen.getByLabelText(/主要巡查内容/u)).toHaveValue(suggestion.content.inspectionContent)
    expect(api.create).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: /查看润色稿|撤销填入|文字描述|重新整理/u })).not.toBeInTheDocument()
    expect(screen.queryByLabelText("现场描述")).not.toBeInTheDocument()
    change(/整改要求/u, "测试-人工复核")
    fireEvent.click(button("暂存"))
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1))
    expect(api.create).toHaveBeenCalledWith("test-project", expect.objectContaining({
      groupCode: "inspection", subType: "quality", action: "draft",
      content: { ...suggestion.content, inspectionPart: "测试-手改部位", workName: "测试-手填工作", rectification: "测试-人工复核" },
    }))
  })

  it("整理失败时原话不回填，只能用麦克风重新录音", async () => {
    const mic = mockMic()
    open()
    const raw = "测试-那个呃我看三楼模板松了，让他们赶紧加固"
    ask.mockResolvedValueOnce({ ok: true, data: { retryText: raw, content: {} } })
    await record()
    await waitFor(() => expect(toast).toHaveBeenCalledWith("未能整理这段描述，请重新录音", { tone: "error" }))
    expect(screen.queryByLabelText("现场描述")).not.toBeInTheDocument()
    expect(screen.queryByDisplayValue(raw)).not.toBeInTheDocument()
    expect(screen.getByLabelText(/巡查部位/u)).toHaveValue("")
    expect(screen.queryByRole("button", { name: "重新整理" })).not.toBeInTheDocument()
    ask.mockResolvedValueOnce({ ok: true, data: suggestion })
    await record()
    await waitFor(() => expect(screen.getByLabelText(/巡查部位/u)).toHaveValue(suggestion.content.inspectionPart))
    expect(ask.mock.calls[1]?.[1]?.body).toMatchObject({ audio: btoa("fake-test-recording") })
    expect(ask.mock.calls[1]?.[1]?.body).not.toHaveProperty("text")
    expect(mic.get).toHaveBeenCalledTimes(2)
  })

  it("施工环境的影响原因直接使用润色结果，响应缺少成稿时不回填转写原话", async () => {
    mockMic()
    open("construction", "environment")
    const raw = "因降雨原因导致施工暂停"
    const polishedText = "受降雨影响，现场施工暂停。"
    const content = { weatherOk: false, impactReason: polishedText }
    ask.mockResolvedValueOnce({ ok: true, data: { text: raw, content } })
    await record()
    await waitFor(() => expect(toast).toHaveBeenCalledWith("未能整理这段描述，请重新录音", { tone: "error" }))
    expect(screen.queryByDisplayValue(raw)).not.toBeInTheDocument()
    expect(screen.getByLabelText(/影响原因/u)).toHaveValue("")
    expect(screen.getByRole("switch", { name: /天气状况良好/u })).toHaveAttribute("aria-checked", "true")
    ask.mockResolvedValueOnce({ ok: true, data: { polishedText, content } })
    await record()
    await waitFor(() => expect(screen.getByLabelText(/影响原因/u)).toHaveValue(polishedText))
    expect(screen.getByRole("switch", { name: /天气状况良好/u })).toHaveAttribute("aria-checked", "false")
    expect(screen.queryByLabelText("现场描述")).not.toBeInTheDocument()
  })

  it("拒绝麦克风后可直接编辑原表单，不展开其他入口", async () => {
    mockMic(() => Promise.reject(new DOMException("test", "NotAllowedError")))
    open()
    press()
    await waitFor(() => expect(toast).toHaveBeenCalledWith("无法使用麦克风，请检查录音权限", { tone: "error" }))
    expect(ask).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "文字描述" })).not.toBeInTheDocument()
    change(/存在问题及处理情况/u, "测试-已手动修改")
    expect(screen.getByLabelText(/存在问题及处理情况/u)).toHaveValue("测试-已手动修改")
    expect(button("暂存")).toBeEnabled()
  })

  it("录音取消和关闭表单释放麦克风，不发送被取消的音频", async () => {
    const mic = mockMic()
    const view = open()
    press()
    await recording()
    fireEvent.pointerCancel(button("智能语音填表"), pointer)
    expect(button("暂存")).toBeEnabled()
    press()
    await recording()
    view.unmount()
    await waitFor(() => expect(mic.release).toHaveBeenCalledTimes(2))
    expect(ask).not.toHaveBeenCalled()
  })

  it("短按、移开和系统取消不会上传，等待授权中松手后停用麦克风", async () => {
    const mic = mockMic()
    open()
    const control = button("智能语音填表")
    fireEvent.click(control)
    expect(mic.get).not.toHaveBeenCalled()
    press()
    await recording()
    fireEvent.pointerUp(control, pointer)
    await waitFor(() => expect(mic.release).toHaveBeenCalledTimes(1))
    press()
    await recording()
    fireEvent.pointerMove(control, { ...pointer, clientY: -100, pointerType: "touch" })
    await waitFor(() => expect(mic.release).toHaveBeenCalledTimes(2))
    let allow!: () => void
    const late = vi.fn()
    mockMic(() => new Promise(done => {
      allow = () => done({ getTracks: () => [{ stop: late }] } as unknown as MediaStream)
    }))
    press()
    expect(control).toHaveAttribute("data-phase", "requesting")
    fireEvent.pointerUp(control, pointer)
    await act(async () => allow())
    expect(late).toHaveBeenCalledTimes(1)
    expect(control).toHaveAttribute("aria-pressed", "false")
    expect(ask).not.toHaveBeenCalled()
  })

  it("键盘按住空格开始，重复按键不重复录音，松开时只生成一次", async () => {
    const mic = mockMic()
    open()
    const control = button("智能语音填表")
    ask.mockResolvedValueOnce({ ok: true, data: suggestion })
    fireEvent.keyDown(control, { key: " " })
    fireEvent.keyDown(control, { key: " ", repeat: true })
    await recording()
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1600)
    fireEvent.keyUp(control, { key: " " })
    now.mockRestore()
    await waitFor(() => expect(screen.getByLabelText(/主要巡查内容/u)).toHaveValue(suggestion.content.inspectionContent))
    expect(mic.get).toHaveBeenCalledTimes(1)
    expect(mic.release).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText(/巡查部位/u)).toHaveValue(suggestion.content.inspectionPart)
  })

  it("再次录音只改上次自动填写的值，手工核对过的内容不动", async () => {
    mockMic()
    open()
    ask.mockResolvedValueOnce({ ok: true, data: suggestion })
    await record()
    await waitFor(() => expect(screen.getByLabelText(/施工工作名称/u)).toHaveValue(suggestion.content.workName))
    change(/整改要求/u, "测试-人工加固要求")
    change(/施工工作名称/u, "")
    ask.mockResolvedValueOnce({ ok: true, data: {
      polishedText: "测试-三楼支架松动。", content: { issues: "测试-支架松动", rectification: "测试-处理", workName: "测试-支架" },
    } })
    await record()
    await waitFor(() => expect(screen.getByLabelText(/存在问题及处理情况/u)).toHaveValue("测试-支架松动"))
    expect(screen.getByLabelText(/整改要求/u)).toHaveValue("测试-人工加固要求")
    expect(screen.getByLabelText(/施工工作名称/u)).toHaveValue("")
  })

  it("语音识别失败可继续手填，取消后不接收迟到的结果", async () => {
    mockMic()
    open()
    ask.mockRejectedValueOnce(new Error("测试-识别服务异常"))
    await record()
    await waitFor(() => expect(toast).toHaveBeenCalledWith("测试-识别服务异常", { tone: "error" }))
    expect(button("暂存")).toBeEnabled()
    let resolve!: () => void
    ask.mockImplementationOnce(() => new Promise(done => { resolve = () => done({ ok: true, data: suggestion }) }))
    await record()
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2))
    expect(button("智能语音填表")).toHaveAttribute("aria-busy", "true")
    fireEvent.keyDown(window, { key: "Escape" })
    expect(ask.mock.calls[1]?.[1]?.signal?.aborted).toBe(true)
    await act(async () => resolve())
    expect(screen.getByLabelText(/整改要求/u)).toHaveValue("")
    expect(button("暂存")).toBeEnabled()
  })
})
