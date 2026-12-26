import { BarChart, Button, Grid, Panel, Progress, Stack, formatMoney, formatNumber } from "@lanyun/ui"
import type { ProjectHomeData } from "./types"

export function InvestmentPanel({ investment, width }: {
  investment: ProjectHomeData["investment"]
  width: number
}) {
  const money = [
    { label: "产值", name: "累计完成产值", amount: investment.completedValue },
    { label: "应付", name: "按合同累计应付", amount: investment.payableAmount },
    { label: "实付", name: "累计实际支付", amount: investment.actualPaidAmount },
  ]
  const amounts = money.map(({ label, amount }) => ({ label, value: Number(amount), display: formatMoney(amount) }))
  const maximum = Math.max(...amounts.map((item) => item.value))
  const unit = maximum >= 100000000 ? 100000000 : maximum >= 10000 ? 10000 : 1
  const suffix = unit === 100000000 ? "亿" : unit === 10000 ? "万" : ""
  const wide = width >= 530
  const moneyRows = [
    { name: "建安投资", amount: investment.buildingInvestment },
    ...money,
    { name: "支付差额（应付 − 实付）", amount: investment.paymentGap },
  ]

  return (
    <Panel className="flex-1" title="投资支付分析">
      <Grid columns={wide && maximum > 0 ? 2 : 1} gap="lg" className="items-center">
        <Stack gap="md">
          {moneyRows.map(({ name, amount }) => (
            <Stack key={name} direction="row" justify="between" gap="xs" wrap>
              <span className="ly-footnote text-muted-foreground">{name}</span>
              <span className="ly-headline ly-num ml-auto wrap-anywhere">{formatMoney(amount)}</span>
            </Stack>
          ))}
        </Stack>
        {maximum > 0 && (
          <div className={maximum >= 1000000 ? "pr-16" : "pr-10"}>
            <BarChart label={amounts.map((item) => `${item.label} ${item.display}`).join("，")}
              data={amounts} height={wide ? 134 : 84}
              format={(v) => `${formatNumber(v / unit, { decimals: v % unit === 0 ? 0 : 2 })}${suffix}`} />
          </div>
        )}
      </Grid>
    </Panel>
  )
}

export function ProgressPanel({ home, onEdit }: { home: ProjectHomeData; onEdit?: () => void }) {
  const investment = home.investment
  const progress = home.constructionProgress
  const days = progress.totalDays === null
    ? `${formatNumber(progress.constructedDays)} 天`
    : `${formatNumber(progress.constructedDays)} / ${formatNumber(progress.totalDays)} 天`
  const ratios = [
    { label: "工期消耗", value: progress.ratio, tone: "blue" },
    { label: "形象进度完成比例", value: home.profile.physicalProgressRatio, tone: "green" },
    { label: "投资完成比例", value: investment.ratio, tone: "purple" },
    { label: "应付款支付比例", value: investment.paidRatio, tone: "amber" },
  ] as const
  return (
    <Panel title="工程进度对比" action={onEdit && (
      <Button variant="plain" size="sm" onClick={onEdit}>修改进度</Button>
    )}>
      <Stack gap="sm" className="h-full" justify="between">
        {ratios.map(({ label, value, tone }) => (
          <Progress key={label} label={label} valueText={value == null ? "—" : `${value}%`}
            tone={tone} value={Math.min(100, Math.max(0, Number(value ?? 0)))} />
        ))}
        <Stack direction="row" justify="between" wrap gap="xs" className="ly-footnote text-muted-foreground">
          <span>已施工 <span className="ly-num">{days}</span></span>
          {progress.totalDays !== null && (
            <span>剩余工期 <span className="ly-num">{formatNumber(Math.max(0, progress.totalDays - progress.constructedDays))} 天</span></span>
          )}
          <span>计划工期 <span className="ly-num">{home.project.startDate} 至 {home.project.endDate || "—"}</span></span>
        </Stack>
      </Stack>
    </Panel>
  )
}
