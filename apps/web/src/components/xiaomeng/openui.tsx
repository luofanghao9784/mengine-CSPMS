import { Button, List, ListHead, ListRow, Progress } from "@lanyun/ui"
import { Checkbox } from "@/components/ui/checkbox"
import { createLibrary, defineComponent, Renderer } from "@openuidev/react-lang"
import { useState } from "react"
import { z } from "zod/v4"
import styles from "./openui.module.css"

const title = z.string().trim().min(1).max(100)
const items = z.array(z.string().trim().min(1).max(300)).min(1).max(20)
const checklist = z.object({ title, items })
const comparison = z.object({
  title,
  columns: z.array(title).min(2).max(6),
  rows: z.array(z.array(z.string().max(300)).max(6)).min(1).max(20),
})
const bars = z.object({
  title,
  unit: z.string().max(20),
  labels: items,
  values: z.array(z.number().nonnegative()).min(1).max(20),
})

function Checklist({ title, items }: z.infer<typeof checklist>) {
  const [checked, setChecked] = useState<boolean[]>(() => items.map(() => false))
  return (
    <fieldset className={styles.list}>
      <legend>{title}</legend>
      <div className={styles.count} aria-live="polite">完成 {checked.filter(Boolean).length} / {items.length}</div>
      {items.map((item, index) => (
        <label key={index}>
          <Checkbox checked={checked[index]} onCheckedChange={() => {
            setChecked((previous) => previous.map((done, i) => i === index ? !done : done))
          }} />
          <span>{item}</span>
        </label>
      ))}
    </fieldset>
  )
}

const library = createLibrary({
  components: [
    defineComponent({
      name: "Checklist",
      description: "可勾选的临时清单",
      props: checklist,
      component: ({ props }) => <Checklist {...props} />,
    }),
    defineComponent({
      name: "Comparison",
      description: "对比表",
      props: comparison,
      component: ({ props }) => (
        <div className={styles.scroll}>
          <strong>{props.title}</strong>
          <List className="cspms-data" label={props.title} columns={`repeat(${props.columns.length}, 1fr)`} minWidth={props.columns.length * 120 + 24} stickyFirst={props.columns.length > 2}>
            <ListHead columns={props.columns.map((label, index) => ({ key: String(index), label }))} />
            {props.rows.map((row, i) => (
              <ListRow key={i}>{row.map((cell, j) => <div role="cell" key={j}>{cell}</div>)}</ListRow>
            ))}
            </List>
        </div>
      ),
    }),
    defineComponent({
      name: "Bars",
      description: "条形图",
      props: bars,
      component: ({ props }) => {
        const maximum = Math.max(...props.values) || 1
        return (
          <figure>
            <figcaption>{props.title}</figcaption>
            {props.labels.map((label, i) => (
              <div key={i} className={styles.bar}>
                <span>{label}</span><strong>{props.values[i]} {props.unit.trim() || "（未提供单位）"}</strong>
                <div aria-hidden="true"><Progress value={Math.max(0, props.values[i]! / maximum * 100)} /></div>
              </div>
            ))}
          </figure>
        )
      },
    }),
  ],
})

// 仅允许一条组件声明，参数须为 JSON 字面量。拒绝表达式、引用和工具调用。
function validatedProgram(source: string) {
  const match = source.trim().match(/^root\s*=\s*(Checklist|Comparison|Bars)\s*\(([\s\S]*)\)\s*;?$/u)
  if (!match) return null
  let args: unknown
  try {
    args = JSON.parse(`[${match[2]}]`)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  if (!Array.isArray(args)) return null
  const [title, a, b, c] = args
  switch (match[1]) {
    case "Checklist":
      if (args.length !== 2 || !checklist.safeParse({ title, items: a }).success) return null
      break
    case "Comparison": {
      const table = comparison.safeParse({ title, columns: a, rows: b })
      if (args.length !== 3 || !table.success || table.data.rows.some(row => row.length !== table.data.columns.length)) return null
      break
    }
    case "Bars": {
      const chart = bars.safeParse({ title, unit: a, labels: b, values: c })
      if (args.length !== 4 || !chart.success || chart.data.labels.length !== chart.data.values.length) return null
      break
    }
  }
  return `root = ${match[1]}(${args.map(value => JSON.stringify(value)).join(", ")})`
}

export function OpenUIReply({ content }: { content: string }) {
  const [failed, setFailed] = useState(false)
  const [raw, setRaw] = useState(false)
  const start = content.search(/^\s*root\s*=/mu)
  const intro = content.slice(0, start).replace(/```(?:openui(?:-lang)?)?\s*$/iu, "").trim()
  const program = validatedProgram(content.slice(start).replace(/```\s*$/u, ""))
  if (failed || !program) return <p>{content}</p>
  return (
    <div className={styles.reply}>
      {intro && <p>{intro}</p>}
      <div className={styles.card}>
        <div hidden={raw}>
          <Renderer library={library} response={program} publishObservability={false}
            onError={(errors) => { if (errors.some(error => error.severity !== "warning")) setFailed(true) }} />
        </div>
        {raw && <pre>{content.slice(start).trim()}</pre>}
        <div className="mt-3 flex justify-end">
          <Button size="sm" variant="outline" onClick={() => setRaw(!raw)}>{raw ? "查看卡片" : "查看原文"}</Button>
        </div>
      </div>
    </div>
  )
}

const examples = [
  { name: "清单", source: 'root = Checklist("示例 · 巡查前准备", ["核对本次巡查范围", "准备检查表和记录设备", "回顾上次发现的问题"])' },
  { name: "对比表", source: 'root = Comparison("示例 · 两种巡查安排", ["项目","安排一","安排二"],[["时间","上午","下午"],["人数","2 人","3 人"],["重点","材料进场","整改复查"]])' },
  { name: "条形图", source: 'root = Bars("示例 · 每周巡查次数", "次", ["第一周","第二周","第三周","第四周"], [5, 8, 6, 10])' },
]

export function OpenUIDemo({ onBack }: { onBack: () => void }) {
  const [example, setExample] = useState(examples[0]!)
  return (
    <div className={styles.demo}>
      <div className="flex items-center justify-between">
        <h2>试用 OpenUI</h2>
        <Button variant="outline" onClick={onBack}>
          返回对话
        </Button>
      </div>
      <p>以下为模拟数据。清单可临时勾选，不会写入项目。</p>
      <div className={styles.tabs}>
        {examples.map(item => (
          <button key={item.name} type="button" aria-pressed={item === example}
            onClick={() => setExample(item)}>{item.name}</button>
        ))}
      </div>
      <OpenUIReply key={example.name} content={example.source} />
    </div>
  )
}
