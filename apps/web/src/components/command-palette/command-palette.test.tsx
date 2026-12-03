import { useEffect, useState } from "react"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { stubMatchMedia } from "@/test/motion-env"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { CommandPalette } from "./command-palette"
import { DEMO_COMMAND_GROUPS } from "./demo-groups"
import { filterGroups, flatItemIds } from "./match"
import type { CommandPaletteItem } from "./types"
import { useCommandPaletteHotkey } from "./use-command-palette-hotkey"

const DEMO_FLAT_IDS = flatItemIds(filterGroups(DEMO_COMMAND_GROUPS, ""))

function Harness({
  defaultOpen = false,
  onSelect,
}: {
  defaultOpen?: boolean
  onSelect?: (item: CommandPaletteItem) => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  useCommandPaletteHotkey(true, () => setOpen((value) => !value))
  return (
    <>
      <button type="button">页面里的其它按钮</button>
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        groups={DEMO_COMMAND_GROUPS}
        onSelect={onSelect}
      />
    </>
  )
}

/**
 * 夹具：命令面板先打开，独立的业务「编辑记录」弹窗随后打开。
 * 用于验证后台命令面板不会截走后开弹窗里 textarea 的方向键与回车。
 */
function LaterEditDialogHarness({ onSelect }: { onSelect?: (item: CommandPaletteItem) => void }) {
  const [paletteOpen, setPaletteOpen] = useState(true)
  const [editOpen, setEditOpen] = useState(false)

  useEffect(() => {
    setEditOpen(true)
  }, [])

  return (
    <>
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        groups={DEMO_COMMAND_GROUPS}
        onSelect={onSelect}
      />
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent>
          <DialogTitle>编辑记录（演示）</DialogTitle>
          <DialogDescription>独立业务弹窗夹具，不参与命令面板的键盘处理。</DialogDescription>
          <textarea aria-label="截止本周末完成形象进度" />
        </DialogContent>
      </Dialog>
    </>
  )
}

beforeEach(() => {
  stubMatchMedia(false)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("验收 1：唤起、聚焦与 Esc", () => {
  it("正向：Ctrl+K 打开面板且输入框聚焦", async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const outside = screen.getByRole("button", { name: "页面里的其它按钮" })
    outside.focus()

    await user.keyboard("{Control>}k{/Control}")
    const dialog = await screen.findByRole("dialog", { name: "命令面板" })
    expect(dialog).toBeInTheDocument()

    const input = screen.getByRole("searchbox")
    await waitFor(() => expect(input).toHaveFocus())
  })

  it("正向：Meta+K 同样可唤起", async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.keyboard("{Meta>}k{/Meta}")
    expect(await screen.findByRole("dialog", { name: "命令面板" })).toBeInTheDocument()
  })

  it("Esc 关闭并还原焦点到打开前的元素", async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const outside = screen.getByRole("button", { name: "页面里的其它按钮" })
    await user.click(outside)
    await user.keyboard("{Control>}k{/Control}")
    await screen.findByRole("dialog", { name: "命令面板" })

    await user.keyboard("{Escape}")
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
    )
    expect(outside).toHaveFocus()
  })
})

describe("验收 2：选择与空态", () => {
  it("方向键循环选中：末项后向下回到首项", async () => {
    const user = userEvent.setup()
    render(<Harness defaultOpen />)

    const firstId = `cmdk-option-${DEMO_FLAT_IDS[0]}`
    const lastId = `cmdk-option-${DEMO_FLAT_IDS.at(-1)!}`
    const selectedId = () =>
      screen
        .getAllByRole("option")
        .find((node) => node.getAttribute("aria-selected") === "true")?.id

    await waitFor(() => expect(selectedId()).toBe(firstId))

    for (let step = 0; step < DEMO_FLAT_IDS.length; step += 1) {
      await user.keyboard("{ArrowDown}")
    }
    await waitFor(() => expect(selectedId()).toBe(firstId))

    await user.keyboard("{ArrowUp}")
    await waitFor(() => expect(selectedId()).toBe(lastId))
  })

  it("无匹配结果时展示空态", async () => {
    const user = userEvent.setup()
    render(<Harness defaultOpen />)

    await user.type(screen.getByRole("searchbox"), "不会命中的关键字-zzz")
    expect(screen.getByText("无匹配结果")).toBeInTheDocument()
    expect(screen.queryAllByRole("option")).toHaveLength(0)
  })

  it("命中 keywords 时列表出现对应项", async () => {
    const user = userEvent.setup()
    render(<Harness defaultOpen />)

    await user.type(screen.getByRole("searchbox"), "xm")
    expect(await screen.findByRole("option", { name: /测试-项目甲/ })).toBeInTheDocument()
  })
})

describe("验收 3：减少动效", () => {
  it("开启 prefers-reduced-motion 时面板不加弹出动画类", () => {
    stubMatchMedia(true)
    render(<Harness defaultOpen />)

    expect(screen.getByRole("dialog", { name: "命令面板" })).not.toHaveClass("cmdk-panel-animated")
  })
})

describe("验收 4：焦点陷阱", () => {
  it("面板打开时外部按钮不在无障碍树中", () => {
    render(<Harness defaultOpen />)
    expect(screen.queryByRole("button", { name: "页面里的其它按钮" })).not.toBeInTheDocument()
  })
})

describe("验收 5：输入安全", () => {
  it("输入中文、拼音关键词与正则元字符不崩溃", async () => {
    const user = userEvent.setup()
    render(<Harness defaultOpen />)

    const input = screen.getByRole("searchbox")
    await user.type(input, "监理")
    await user.clear(input)
    await user.type(input, "xm")
    await user.clear(input)
    await user.type(input, ".*(test)?")
    expect(screen.getByRole("dialog", { name: "命令面板" })).toBeInTheDocument()
  })
})

describe("双向权限替代：命中 / 无命中回调", () => {
  it("正向：有命中时回车触发 onSelect", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    await user.type(screen.getByRole("searchbox"), "总览")
    await user.keyboard("{Enter}")
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe("overview")
  })

  it("反向：无命中时回车不触发 onSelect", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    await user.type(screen.getByRole("searchbox"), "不会命中")
    await user.keyboard("{Enter}")
    expect(onSelect).not.toHaveBeenCalled()
  })
})

describe("验收 6：鼠标点选", () => {
  const selectedId = () =>
    screen
      .getAllByRole("option")
      .find((node) => node.getAttribute("aria-selected") === "true")?.id

  it("正向：点击列表项触发 onSelect 并关闭面板", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    await user.click(screen.getByRole("option", { name: /测试-总览页/ }))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe("overview")
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
    )
  })

  it("正向：点击非首项时打开被点击的一项，而不是当前高亮项", async () => {
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`))
    const target = screen.getByRole("option", { name: /测试-项目甲/ })
    // 只用 click，不触发 mouseenter，确保选择依据是「被点击的项」而非当前高亮。
    fireEvent.click(target)

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe("proj-a")
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
    )
  })

  it("正向：过滤关键字后点击仍打开匹配项", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    await user.type(screen.getByRole("searchbox"), "xm")
    await user.click(screen.getByRole("option", { name: /测试-项目乙/ }))

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe("proj-b")
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
    )
  })
})

describe("验收 7：焦点不在输入框时的键盘操作", () => {
  const selectedId = () =>
    screen
      .getAllByRole("option")
      .find((node) => node.getAttribute("aria-selected") === "true")?.id

  it("正向：输入框失焦后 ↑↓ 仍能移动高亮", async () => {
    const user = userEvent.setup()
    render(<Harness defaultOpen />)

    const input = screen.getByRole("searchbox")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`))

    input.blur()
    expect(input).not.toHaveFocus()

    await user.keyboard("{ArrowDown}")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[1]}`))

    await user.keyboard("{ArrowUp}")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`))
  })

  it("正向：输入框失焦后回车仍能打开当前高亮项", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    const input = screen.getByRole("searchbox")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`))

    input.blur()
    await user.keyboard("{ArrowDown}")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[1]}`))

    await user.keyboard("{Enter}")
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe(DEMO_FLAT_IDS[1])
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
    )
  })

  it("正向：过滤后回车打开当前高亮匹配项", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    await user.type(screen.getByRole("searchbox"), "xm")
    await waitFor(() =>
      expect(screen.getAllByRole("option").map((node) => node.id)).toEqual([
        "cmdk-option-proj-a",
        "cmdk-option-proj-b",
      ]),
    )

    await user.keyboard("{ArrowDown}")
    await waitFor(() => expect(selectedId()).toBe("cmdk-option-proj-b"))
    await user.keyboard("{Enter}")

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe("proj-b")
  })
})

describe("验收 8：输入法组字回车不误打开", () => {
  const selectedId = () =>
    screen
      .getAllByRole("option")
      .find((node) => node.getAttribute("aria-selected") === "true")?.id

  it("组字中（isComposing）的回车不取消事件、不打开、不关闭面板", async () => {
    render(<Harness defaultOpen onSelect={vi.fn()} />)

    const input = screen.getByRole("searchbox")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`))

    const notCanceled = fireEvent.keyDown(input, { key: "Enter", isComposing: true })

    expect(notCanceled).toBe(true)
    expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`)
    expect(screen.getByRole("dialog", { name: "命令面板" })).toBeInTheDocument()
  })

  it("compositionend 后的 229 确认回车不拦截，随后普通回车才打开", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<Harness defaultOpen onSelect={onSelect} />)

    const input = screen.getByRole("searchbox")
    await waitFor(() => expect(selectedId()).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`))

    const notCanceled = fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })

    expect(notCanceled).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.getByRole("dialog", { name: "命令面板" })).toBeInTheDocument()

    await user.keyboard("{Enter}")

    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]?.id).toBe(DEMO_FLAT_IDS[0])
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "命令面板" })).not.toBeInTheDocument(),
    )
  })
})

describe("验收 9：后开业务弹窗的按键不被后台命令面板截走", () => {
  const panelElement = () => document.querySelector<HTMLElement>('[data-slot="cmdk-panel"]')
  const selectedElement = () =>
    document.querySelector<HTMLElement>('[data-slot="cmdk-item"][data-selected="true"]')

  it("后开的编辑弹窗中 textarea 收到 ↓ / Enter 时，面板不移动高亮、不打开、不关闭、不取消事件", async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(<LaterEditDialogHarness onSelect={onSelect} />)

    await waitFor(() => expect(panelElement()).not.toBeNull())
    await waitFor(() =>
      expect(selectedElement()?.id).toBe(`cmdk-option-${DEMO_FLAT_IDS[0]}`),
    )
    const selectedBefore = selectedElement()?.id
    const panel = panelElement()!

    const textarea = await waitFor(() => {
      const node = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="截止本周末完成形象进度"]',
      )
      expect(node).not.toBeNull()
      return node!
    })
    await user.click(textarea)
    expect(textarea).toHaveFocus()

    const arrowDownNotCanceled = fireEvent.keyDown(textarea, { key: "ArrowDown" })
    expect(arrowDownNotCanceled).toBe(true)
    expect(selectedElement()?.id).toBe(selectedBefore)
    expect(onSelect).not.toHaveBeenCalled()
    expect(panel.isConnected).toBe(true)

    const enterNotCanceled = fireEvent.keyDown(textarea, { key: "Enter" })
    expect(enterNotCanceled).toBe(true)
    expect(selectedElement()?.id).toBe(selectedBefore)
    expect(onSelect).not.toHaveBeenCalled()
    expect(panel.isConnected).toBe(true)
  })
})
