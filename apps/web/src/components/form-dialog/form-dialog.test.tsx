import { useState } from "react"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"

import { Button } from "@/components/ui/button"

import { FormDialog, validateFormDialogFields } from "./form-dialog"
import type { FormDialogField, FormDialogGroup, FormDialogValues } from "./types"

const groups: FormDialogGroup[] = [
  { id: "basic", title: "基本信息（演示）" },
  { id: "extra", title: "补充说明（演示）" },
]

const fields: FormDialogField[] = [
  { id: "title", groupId: "basic", label: "标题（演示）", required: true },
  { id: "code", groupId: "basic", label: "编码（演示）" },
  { id: "note", groupId: "extra", label: "备注（演示）", type: "textarea" },
]

function Demo({
  defaultOpen = false,
  initialDirty = false,
}: {
  defaultOpen?: boolean
  initialDirty?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [values, setValues] = useState<FormDialogValues>({ title: "", code: "", note: "" })
  const [dirty, setDirty] = useState(initialDirty)
  const onSave = vi.fn()
  const onDraft = vi.fn()
  const onCancel = vi.fn()

  return (
    <>
      <Button onClick={() => setOpen(true)}>打开表单弹窗</Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title="测试表单（演示）"
        description="分组表单弹窗验收用例。"
        groups={groups}
        fields={fields}
        values={values}
        dirty={dirty}
        onFieldChange={(fieldId, value) => {
          setValues((prev) => ({ ...prev, [fieldId]: value }))
          setDirty(true)
        }}
        onCancel={onCancel}
        onDraft={onDraft}
        onSave={onSave}
      />
    </>
  )
}

describe("validateFormDialogFields 必填", () => {
  it("反向：缺少必填项时返回错误", () => {
    const errors = validateFormDialogFields(fields, { title: "  ", code: "X-1（演示）" })
    expect(errors.title).toBe("请填写此项")
    expect(errors.code).toBeUndefined()
  })

  it("正向：必填已填时无错误", () => {
    const errors = validateFormDialogFields(fields, { title: "测试（演示）" })
    expect(errors.title).toBeUndefined()
  })

  it("正向：字段提供 requiredMessage 时优先使用该文案", () => {
    const errors = validateFormDialogFields(
      [{ id: "title", groupId: "basic", label: "标题（演示）", required: true, requiredMessage: "请输入标题" }],
      { title: "  " },
    )
    expect(errors.title).toBe("请输入标题")
  })
})

describe("FormDialog 保存与暂存", () => {
  it("反向：保存时校验必填，未通过不关闭", async () => {
    const user = userEvent.setup()
    render(<Demo defaultOpen />)

    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(screen.getByRole("alert")).toHaveTextContent("请填写此项")
    expect(screen.getByRole("dialog", { name: "测试表单（演示）" })).toBeInTheDocument()
  })

  it("正向：暂存回调与保存回调区分", async () => {
    const user = userEvent.setup()
    const onDraft = vi.fn()
    const onSave = vi.fn()

    function Harness() {
      const [open, setOpen] = useState(true)
      const [values] = useState<FormDialogValues>({ title: "", code: "C-1（演示）", note: "" })
      return (
        <FormDialog
          open={open}
          onOpenChange={setOpen}
          title="测试表单（演示）"
          groups={groups}
          fields={fields}
          values={values}
          dirty
          onFieldChange={() => undefined}
          onCancel={() => undefined}
          onDraft={onDraft}
          onSave={onSave}
        />
      )
    }

    render(<Harness />)
    await user.click(screen.getByRole("button", { name: "暂存" }))
    expect(onDraft).toHaveBeenCalledWith({ title: "", code: "C-1（演示）", note: "" })
    expect(onSave).not.toHaveBeenCalled()
  })

  it("正向：默认显示暂存；hideDraftAction 时只保留取消与保存", () => {
    function Harness({ hide }: { hide?: boolean }) {
      return (
        <FormDialog
          open
          onOpenChange={() => undefined}
          title="测试表单（演示）"
          groups={groups}
          fields={fields}
          values={{ title: "标题（演示）", code: "C-2（演示）", note: "" }}
          dirty={false}
          onFieldChange={() => undefined}
          hideDraftAction={hide}
          onCancel={() => undefined}
          onDraft={() => undefined}
          onSave={() => undefined}
        />
      )
    }

    const { rerender } = render(<Harness />)
    expect(screen.getByRole("button", { name: "暂存" })).toBeInTheDocument()

    rerender(<Harness hide />)
    expect(screen.queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument()
  })

  it("正向：saveLabel / cancelLabel 可改文案，不传时仍为保存与取消", () => {
    function Harness({ saveLabel, cancelLabel }: { saveLabel?: string; cancelLabel?: string }) {
      return (
        <FormDialog
          open
          onOpenChange={() => undefined}
          title="测试表单（演示）"
          groups={groups}
          fields={fields}
          values={{ title: "标题（演示）" }}
          dirty={false}
          hideDraftAction
          onFieldChange={() => undefined}
          onCancel={() => undefined}
          onDraft={() => undefined}
          onSave={() => undefined}
          saveLabel={saveLabel}
          cancelLabel={cancelLabel}
        />
      )
    }

    const { rerender } = render(<Harness />)
    expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "取消" })).toBeInTheDocument()

    rerender(<Harness saveLabel="确认" cancelLabel="关闭" />)
    expect(screen.getByRole("button", { name: "确认" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "取消" })).not.toBeInTheDocument()
  })

  it("正向：必填通过后保存并关闭", async () => {
    const user = userEvent.setup()
    render(<Demo defaultOpen />)

    await user.type(screen.getByLabelText(/标题（演示）/), "测试标题（演示）")
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(screen.queryByRole("dialog", { name: "测试表单（演示）" })).not.toBeInTheDocument()
  })

  it("保存期间关闭并重开后，旧保存完成不触发关闭", async () => {
    const user = userEvent.setup()
    let resolveSave!: () => void
    const pending = new Promise<void>((resolve) => { resolveSave = resolve })
    const onSave = vi.fn(() => pending)
    const onOpenChange = vi.fn()
    const props = {
      title: "测试表单（演示）",
      groups,
      fields,
      values: { title: "测试标题（演示）" },
      dirty: false,
      onOpenChange,
      onFieldChange: vi.fn(),
      onCancel: vi.fn(),
      onDraft: vi.fn(),
      onSave,
    }
    const { rerender } = render(<FormDialog {...props} open />)
    expect(screen.getByRole("dialog", { name: props.title })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(onSave).toHaveBeenCalledExactlyOnceWith(props.values)

    rerender(<FormDialog {...props} open={false} />)
    expect(screen.queryByRole("dialog", { name: props.title })).not.toBeInTheDocument()
    rerender(<FormDialog {...props} open />)
    expect(screen.getByRole("dialog", { name: props.title })).toBeInTheDocument()
    await act(async () => resolveSave())

    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(screen.getByRole("dialog", { name: props.title })).toBeInTheDocument()
  })

  it("必填字段变为有效后立即清除该字段的错误，保留其他错误", async () => {
    const user = userEvent.setup()
    const props = {
      open: true,
      title: "测试表单（演示）",
      groups,
      fields: [
        { ...fields[0]!, requiredMessage: "请输入测试标题" },
        { ...fields[1]!, required: true, requiredMessage: "请输入测试编码" },
      ],
      dirty: false,
      onOpenChange: vi.fn(),
      onFieldChange: vi.fn(),
      onCancel: vi.fn(),
      onDraft: vi.fn(),
      onSave: vi.fn(),
    }
    const { rerender } = render(<FormDialog {...props} values={{}} />)
    const title = screen.getByRole("textbox", { name: "标题（演示）" })
    const code = screen.getByRole("textbox", { name: "编码（演示）" })
    expect(title).toHaveValue("")
    expect(code).toHaveValue("")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "保存" }))
    expect(title).toHaveAccessibleDescription("请输入测试标题")
    expect(code).toHaveAccessibleDescription("请输入测试编码")
    expect(props.onSave).not.toHaveBeenCalled()

    rerender(<FormDialog {...props} values={{ title: "测试标题（演示）" }} />)
    expect(title).toHaveValue("测试标题（演示）")
    expect(title).toHaveAttribute("aria-invalid", "false")
    expect(title).not.toHaveAttribute("aria-describedby")
    expect(code).toHaveAttribute("aria-invalid", "true")
    expect(code).toHaveAccessibleDescription("请输入测试编码")
    expect(screen.getByRole("alert")).toHaveTextContent("请输入测试编码")
  })
})

describe("FormDialog 脏数据关闭", () => {
  it("正向：有未保存修改时关闭需确认", async () => {
    const user = userEvent.setup()
    render(<Demo defaultOpen initialDirty />)

    await user.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).toBeInTheDocument()
    expect(screen.getByText("测试表单（演示）")).toBeInTheDocument()
  })

  it("键盘：弹窗打开时 Tab 不跑到外部按钮", async () => {
    const user = userEvent.setup()
    render(
      <>
        <Demo defaultOpen />
        <Button>外部按钮（演示）</Button>
      </>
    )

    const dialog = screen.getByRole("dialog", { name: "测试表单（演示）" })
    const outside = screen.getByText("外部按钮（演示）")

    const visited = new Set<Element>()
    for (let step = 0; step < 8; step += 1) {
      await user.tab()
      if (dialog.contains(document.activeElement)) visited.add(document.activeElement as Element)
      expect(outside).not.toHaveFocus()
    }

    expect(visited.size).toBeGreaterThanOrEqual(2)
  })
})
describe("FormDialog 提交中禁止关闭", () => {
  function DismissHarness({
    preventDismiss,
    onCancel,
    onOpenChange,
  }: {
    preventDismiss: boolean
    onCancel: () => void
    onOpenChange: (open: boolean) => void
  }) {
    return (
      <FormDialog
        open
        onOpenChange={onOpenChange}
        title="测试表单（演示）"
        groups={groups}
        fields={fields}
        values={{ title: "标题（演示）" }}
        dirty
        preventDismiss={preventDismiss}
        onFieldChange={() => undefined}
        onCancel={onCancel}
        onDraft={() => undefined}
        onSave={() => undefined}
      />
    )
  }

  it("preventDismiss 为 true：无关闭按钮，取消、Esc 与点击遮罩都不关闭表单", async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const onOpenChange = vi.fn()
    render(<DismissHarness preventDismiss onCancel={onCancel} onOpenChange={onOpenChange} />)
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled()

    await user.click(screen.getByRole("button", { name: "取消" }))
    expect(onCancel).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()

    await user.keyboard("{Escape}")
    expect(onCancel).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()

    expect(screen.queryByRole("button", { name: "关闭面板" })).not.toBeInTheDocument()
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!
    expect(overlay).toBeInTheDocument()
    await user.click(overlay)
    expect(onCancel).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()
    expect(screen.getByRole("dialog", { name: "测试表单（演示）" })).toBeInTheDocument()
  })

  it("提交中切换 preventDismiss 为 true：已打开的放弃确认直接收起", async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const onOpenChange = vi.fn()
    const { rerender } = render(
      <DismissHarness preventDismiss={false} onCancel={onCancel} onOpenChange={onOpenChange} />,
    )

    await user.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.getByRole("dialog", { name: "放弃未保存的修改？" })).toBeInTheDocument()

    rerender(<DismissHarness preventDismiss onCancel={onCancel} onOpenChange={onOpenChange} />)
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()
    expect(screen.getByRole("dialog", { name: "测试表单（演示）" })).toBeInTheDocument()
  })

  it("preventDismiss 为 true 时保存完成仍直接关闭弹窗", async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(
      <FormDialog
        open
        onOpenChange={onOpenChange}
        title="测试表单（演示）"
        groups={groups}
        fields={fields}
        values={{ title: "标题（演示）" }}
        dirty
        preventDismiss
        onFieldChange={() => undefined}
        onCancel={() => undefined}
        onDraft={() => undefined}
        onSave={() => undefined}
      />,
    )

    await user.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })
    expect(screen.queryByRole("dialog", { name: "放弃未保存的修改？" })).not.toBeInTheDocument()
  })
})

describe("FormDialog 自定义字段", () => {
  it("renderField 覆盖内置控件，custom 字段的必填校验交给调用方", () => {
    const customField: FormDialogField = {
      id: "table",
      groupId: "basic",
      label: "明细（演示）",
      required: true,
      type: "custom",
    }
    expect(validateFormDialogFields([customField], {}).table).toBeUndefined()

    render(
      <FormDialog
        open
        onOpenChange={() => undefined}
        title="自定义字段（演示）"
        groups={[{ id: "basic", title: "基本信息（演示）" }]}
        fields={[customField]}
        values={{}}
        dirty={false}
        onFieldChange={() => undefined}
        onCancel={() => undefined}
        onDraft={() => undefined}
        onSave={() => undefined}
        renderField={(field, context) => (
          <button type="button" data-testid="custom-control" data-field-id={context.fieldId}>
            {field.label}
          </button>
        )}
      />,
    )

    expect(screen.getByTestId("custom-control").getAttribute("data-field-id")).toContain("table")
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
  })
})

describe("FormDialog 只读查看", () => {
  it("只读时字段禁用，底部只保留关闭按钮", async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    const onDraft = vi.fn()
    render(
      <FormDialog
        open
        onOpenChange={() => undefined}
        readOnly
        title="查看记录（演示）"
        groups={groups}
        fields={fields}
        values={{ title: "只读标题（演示）", code: "R-1（演示）", note: "只读备注（演示）" }}
        dirty={false}
        onFieldChange={() => undefined}
        onCancel={() => undefined}
        onDraft={onDraft}
        onSave={onSave}
      />,
    )

    expect(screen.getByRole("textbox", { name: /标题（演示）/u })).toBeDisabled()
    expect(screen.getByRole("textbox", { name: /编码（演示）/u })).toBeDisabled()
    expect(screen.getByRole("textbox", { name: /备注（演示）/u })).toBeDisabled()
    expect(screen.queryByRole("button", { name: "暂存" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "保存" })).not.toBeInTheDocument()
    expect(onDraft).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "关闭" }))
  })
})
