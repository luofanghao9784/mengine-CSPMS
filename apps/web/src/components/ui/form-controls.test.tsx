import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { Input } from "./input"
import { Label } from "./label"
import { Textarea } from "./textarea"
import { Checkbox } from "./checkbox"
import { Switch } from "./switch"
import { RadioGroup, RadioGroupItem } from "./radio-group"
import { Progress, ProgressLabel, ProgressValue } from "./progress"
import { Badge } from "./badge"
import { Avatar, AvatarFallback } from "./avatar"
import { Kbd } from "./kbd"
import { Separator } from "./separator"
import { Skeleton } from "./skeleton"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table"

describe("表单控件都关联 label（无障碍）", () => {
  it("Input：label 通过 for + aria-labelledby 关联到输入框", () => {
    render(
      <div>
        <Label id="name-label" htmlFor="name">
          项目名称
        </Label>
        <Input id="name" aria-labelledby="name-label" />
      </div>
    )

    expect(screen.getByRole("textbox", { name: "项目名称" })).toHaveAttribute("id", "name")
  })

  it("Textarea：同样可用 label 命名", () => {
    render(
      <div>
        <Label id="note-label" htmlFor="note">
          巡查内容
        </Label>
        <Textarea id="note" aria-labelledby="note-label" />
      </div>
    )

    expect(screen.getByRole("textbox", { name: "巡查内容" })).toBeInTheDocument()
  })

  it("Checkbox：可用 label 命名，点击 label 切换选中", async () => {
    const { default: userEvent } = await import("@testing-library/user-event")
    const user = userEvent.setup()
    render(
      <div>
        <Label id="remember-label" htmlFor="remember">
          记住登录
        </Label>
        <Checkbox id="remember" aria-labelledby="remember-label" />
      </div>
    )

    const checkbox = screen.getByRole("checkbox", { name: "记住登录" })
    expect(checkbox).toHaveAttribute("aria-checked", "false")

    await user.click(screen.getByText("记住登录"))
    expect(checkbox).toHaveAttribute("aria-checked", "true")
  })

  it("Switch：可用 label 命名，点击后切换状态", async () => {
    const { default: userEvent } = await import("@testing-library/user-event")
    const user = userEvent.setup()
    render(
      <div>
        <Label id="notify-label" htmlFor="notify">
          事件提醒
        </Label>
        <Switch id="notify" aria-labelledby="notify-label" />
      </div>
    )

    const control = screen.getByRole("switch", { name: "事件提醒" })
    expect(control).toHaveAttribute("aria-checked", "false")

    await user.click(control)
    expect(control).toHaveAttribute("aria-checked", "true")
  })

  it("RadioGroup：组名与每项名都可读", () => {
    render(
      <div>
        <Label id="level-label">报告等级</Label>
        <RadioGroup defaultValue="一般" aria-labelledby="level-label">
          {["一般", "较重"].map((level) => (
            <div key={level}>
              <RadioGroupItem
                id={`level-${level}`}
                aria-labelledby={`level-${level}-label`}
                value={level}
              />
              <Label id={`level-${level}-label`} htmlFor={`level-${level}`}>
                {level}
              </Label>
            </div>
          ))}
        </RadioGroup>
      </div>
    )

    expect(screen.getByRole("radiogroup", { name: "报告等级" })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: "一般" })).toHaveAttribute("aria-checked", "true")
    expect(screen.getByRole("radio", { name: "较重" })).toHaveAttribute("aria-checked", "false")
  })
})

describe("展示型基础组件", () => {
  it("Progress：暴露 progressbar 角色、取值范围与百分比", () => {
    render(
      <Progress value={36}>
        <ProgressLabel>建设进度</ProgressLabel>
        <ProgressValue />
      </Progress>
    )

    const bar = screen.getByRole("progressbar", { name: "建设进度" })
    expect(bar).toHaveAttribute("aria-valuenow", "36")
    expect(bar).toHaveAttribute("aria-valuemin", "0")
    expect(bar).toHaveAttribute("aria-valuemax", "100")
    expect(screen.getByText("36%")).toBeInTheDocument()
  })

  it("Progress 反向：0 与 100 两个边界都能正常渲染", () => {
    const { rerender } = render(<Progress value={0} aria-label="填报率" />)
    expect(screen.getByRole("progressbar", { name: "填报率" })).toHaveAttribute("aria-valuenow", "0")

    rerender(<Progress value={100} aria-label="填报率" />)
    expect(screen.getByRole("progressbar", { name: "填报率" })).toHaveAttribute("aria-valuenow", "100")
  })

  it("Badge：默认变体用主色，描边变体用边框色", () => {
    render(
      <>
        <Badge>进行中</Badge>
        <Badge variant="outline">草稿</Badge>
      </>
    )

    expect(screen.getByText("进行中").className).toContain("bg-primary")
    expect(screen.getByText("草稿").className).toContain("border-border")
  })

  it("Avatar：没有图片时回退到首字，并带 data-size", () => {
    const { container } = render(
      <Avatar size="sm">
        <AvatarFallback>张</AvatarFallback>
      </Avatar>
    )

    expect(screen.getByText("张")).toHaveAttribute("data-slot", "avatar-fallback")
    expect(container.querySelector('[data-slot="avatar"]')).toHaveAttribute("data-size", "sm")
  })

  it("Kbd：渲染为 kbd 元素，供快捷键提示使用", () => {
    render(<Kbd>Esc</Kbd>)

    const kbd = screen.getByText("Esc")
    expect(kbd.tagName).toBe("KBD")
    expect(kbd).toHaveAttribute("data-slot", "kbd")
  })

  it("Separator：水平与垂直两种朝向都带 data 标记", () => {
    const { container } = render(
      <>
        <Separator />
        <Separator orientation="vertical" />
      </>
    )

    const separators = container.querySelectorAll('[data-slot="separator"]')
    expect(separators).toHaveLength(2)
    expect(separators[0]).toHaveAttribute("aria-orientation", "horizontal")
    expect(separators[1]).toHaveAttribute("aria-orientation", "vertical")
  })

  it("Skeleton：占位块对读屏隐藏，带 data-slot 便于样式挂钩", () => {
    const { container } = render(<Skeleton className="h-4 w-10" aria-hidden="true" />)

    const skeleton = container.querySelector('[data-slot="skeleton"]')
    expect(skeleton).toHaveAttribute("aria-hidden", "true")
    expect(skeleton?.className).toContain("h-4")
  })
})

describe("Card 与 Table 结构", () => {
  it("Card：头部、标题、说明、正文、页脚都带对应 data-slot", () => {
    const { container } = render(
      <Card>
        <CardHeader>
          <CardTitle>测试项目A（演示）</CardTitle>
          <CardDescription>演示说明</CardDescription>
        </CardHeader>
        <CardContent>正文</CardContent>
        <CardFooter>页脚</CardFooter>
      </Card>
    )

    for (const slot of ["card", "card-header", "card-title", "card-description", "card-content", "card-footer"]) {
      expect(container.querySelector(`[data-slot="${slot}"]`)).not.toBeNull()
    }
  })

  it("Card 反向：size=sm 时带 data-size 供样式区分", () => {
    const { container } = render(<Card size="sm">紧凑卡片</Card>)

    expect(container.querySelector('[data-slot="card"]')).toHaveAttribute("data-size", "sm")
  })

  it("Table：表头、表体、行、单元格语义正确，标题可访问", () => {
    render(
      <Table>
        <TableCaption>项目列表（演示）</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>编号</TableHead>
            <TableHead>名称</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>P-0001</TableCell>
            <TableCell>测试项目A（演示）</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    )

    expect(screen.getByRole("table", { name: "项目列表（演示）" })).toBeInTheDocument()
    expect(screen.getAllByRole("columnheader")).toHaveLength(2)
    expect(screen.getAllByRole("cell")).toHaveLength(2)
    expect(screen.getAllByRole("row")).toHaveLength(2)
  })
})
