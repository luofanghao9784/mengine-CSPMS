import { Grid } from "@lanyun/ui"
import type { ReactNode } from "react"

interface DetailField {
  label: ReactNode
  value: ReactNode
  wide?: boolean
}

/** 详情面板内短字段自适应分栏，长文本与附件占一整行。 */
export function DetailGrid({ items }: { items: readonly DetailField[] }) {
  return (
    <Grid min={198} className="cspms-detail-grid">
      {items.map(({ label, value, wide }, index) => (
        <dl key={index} className={wide ? "col-span-full min-w-0" : "min-w-0"}>
          <dt className="ly-footnote text-muted-foreground">{label}</dt>
          <dd className="mt-1 whitespace-pre-wrap ly-body [overflow-wrap:anywhere]">
            {value === "" || value == null ? "—" : value}
          </dd>
        </dl>
      ))}
    </Grid>
  )
}
