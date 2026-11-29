import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { StatusTag } from "./status-tag"
import {
  APPROVAL_STATUSES,
  NEUTRAL_TONE,
  PROJECT_STATUSES,
  toneForStatus,
} from "@/lib/status-tones"

/** 表驱动：每个状态期望的语义色，与设计稿一一对应。 */
const expectedTones: { status: string; tone: string }[] = [
  { status: "待审批", tone: "amber" },
  { status: "商议中", tone: "violet" },
  { status: "进行中", tone: "emerald" },
  { status: "结束申请中", tone: "sky" },
  { status: "已结束", tone: "gray" },
  { status: "已通过", tone: "emerald" },
  { status: "已退回", tone: "rose" },
]

describe("StatusTag 状态 → 颜色映射（表驱动）", () => {
  it("覆盖项目状态五种与审批状态两种，共 7 条", () => {
    expect(PROJECT_STATUSES).toHaveLength(5)
    expect(APPROVAL_STATUSES).toHaveLength(2)
    expect(expectedTones).toHaveLength(7)
  })

  it.each(expectedTones)("$status 渲染为 $tone 语义色并显示状态文案", ({ status, tone }) => {
    render(<StatusTag status={status} />)

    const tag = screen.getByText(status)
    expect(tag).toHaveAttribute("data-tone", tone)
    expect(toneForStatus(status)).toBe(tone)

    // 底色与字色取自对应语义色阶，不只是 data 属性对。
    const toneClasses: Record<string, string> = {
      amber: "bg-tone-amber-bg",
      violet: "bg-tone-violet-bg",
      emerald: "bg-tone-emerald-bg",
      sky: "bg-tone-sky-bg",
      gray: "bg-tone-gray-bg",
      rose: "bg-tone-rose-bg",
    }
    expect(tag.className).toContain(toneClasses[tone])
  })

  it("正向：合法状态使用 shape=full 时渲染成胶囊形，语义色不变", () => {
    render(<StatusTag status="进行中" shape="full" />)

    const tag = screen.getByText("进行中")
    expect(tag).toHaveAttribute("data-tone", "emerald")
    expect(tag.className).toContain("rounded-full")
  })

  it("反向：未知状态得到中性色且不抛错，文案原样显示", () => {
    const unknown = "未知状态（演示）"

    expect(() => render(<StatusTag status={unknown} />)).not.toThrow()
    const tag = screen.getByText(unknown)
    expect(tag).toHaveAttribute("data-tone", NEUTRAL_TONE)
    expect(tag).toHaveAttribute("data-tone", "gray")
  })

  it("反向：空字符串同样落到中性色，渲染不报错", () => {
    const { container } = render(<StatusTag status="" />)
    const tag = container.querySelector('[data-slot="status-tag"]')

    expect(tag).toHaveAttribute("data-tone", "gray")
    expect(tag).toHaveTextContent("")
  })
})

describe("StatusTag 显式语义色", () => {
  it("同名状态可按业务显式指定语义色，不影响全局映射", () => {
    render(<StatusTag status="待审批" tone="sky" />)

    const tag = screen.getByText("待审批")
    expect(tag).toHaveAttribute("data-tone", "sky")
    expect(tag.className).toContain("bg-tone-sky-bg")
    expect(toneForStatus("待审批")).toBe("amber")
  })
})
