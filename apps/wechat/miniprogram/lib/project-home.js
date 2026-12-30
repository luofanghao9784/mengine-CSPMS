const { state, projectRequest } = require('./session')
const { formatNumber, formatMoney, formatPercent } = require('./catalog')

function projectSummary({ constructionProgress, profile, investment, rectificationCounts, hazards, teamSummary }) {
  const progress = [
    ['工期消耗', constructionProgress.ratio, 'blue'],
    ['形象进度', profile.physicalProgressRatio, 'green'],
    ['投资完成', investment.ratio, 'purple'],
    ['应付款支付比例', investment.paidRatio, 'amber'],
  ].map(([label, ratio, tone]) => ({
    label, tone, value: formatPercent(ratio, { ratio: false, decimals: 2 }),
    width: ratio == null ? null : Math.max(0, Math.min(100, Number(ratio))),
  }))
  const payments = [
    ['建安投资', investment.buildingInvestment],
    ['累计完成产值', investment.completedValue],
    ['累计应付', investment.payableAmount],
    ['累计实付', investment.actualPaidAmount],
    ['支付差额', investment.paymentGap],
  ].map(([label, value]) => ({ label, value: formatMoney(value) }))
  const { constructedDays, totalDays } = constructionProgress
  const days = totalDays == null
    ? `已施工 ${formatNumber(constructedDays)} 天`
    : `已施工 ${formatNumber(constructedDays)} / ${formatNumber(totalDays)} 天`
  let events = null
  if (rectificationCounts) {
    const { open, overdue, dispatch, waiting, review } = rectificationCounts
    events = { open, overdue, dispatch, waiting, review, monitor: open - dispatch - waiting - review }
  }
  const activeHazards = state.access.permissions.includes('project.hazard.view')
    ? [...hazards.superDanger, ...hazards.danger].filter(item => item.status === 1)
      .map(item => ({ id: item.id, name: item.categoryName, part: item.part, major: item.isSuperDanger }))
    : []
  const elapsed = '已施工 ' + formatNumber(constructedDays) + ' 天'
  return { progress, days, payments, events, activeHazards, elapsed, team: teamSummary || null,
    totalDays: totalDays == null ? '' : formatNumber(totalDays), progressText: '形象进度 ' + progress[1].value }
}

// 和电脑端共用北京时间的业务日期。周一为第一天，未来日期不计入本周。
function recordSummary({ today, days }) {
  const end = Date.parse(today)
  const weekday = (new Date(end).getUTCDay() + 6) % 7
  const week = Array(7).fill(0)
  let reported = 0
  let approved = 0
  let submitted = 0
  let returned = 0
  let passed = 0
  let failed = 0
  let resources = null
  for (const day of days) {
    if (day.day > today) continue
    const count = day.approved + day.submitted + day.returned
    reported += count
    passed += day.passed
    failed += day.failed
    if (day.parts > 0 && (!resources || day.day > resources.day)) {
      resources = {
        day: day.day, people: formatNumber(day.people), managers: formatNumber(day.managers),
        machines: formatNumber(day.machines), parts: formatNumber(day.parts),
      }
    }
    const slot = weekday - (end - Date.parse(day.day)) / 86400000
    if (slot < 0) continue
    week[slot] = count
    approved += day.approved
    submitted += day.submitted
    returned += day.returned
  }
  const peak = Math.max(1, ...week)
  const bars = week.map((value, index) => ({
    label: '一二三四五六日'[index], value, current: index === weekday,
    height: index > weekday ? 0 : Math.max(8, value / peak * 100),
  }))
  return {
    // 分析接口按业务日期升序返回近 30 天有填报的日期。
    reported, recentFrom: new Date(end - 29 * 86400000).toISOString().slice(0, 10),
    weekFrom: new Date(end - weekday * 86400000).toISOString().slice(0, 10),
    bars, date: today, today: week[weekday], total: approved + submitted + returned, approved, submitted, returned,
    acceptance: {
      total: passed + failed, passed, failed,
      rate: passed + failed ? formatPercent(passed / (passed + failed), { decimals: failed && passed ? 1 : 0 }) : '—',
    },
    resources,
  }
}

async function loadProjectHome() {
  const [data, records] = await Promise.all([
    projectRequest('/home'),
    projectRequest('/home/analysis', 'GET', { group: 'records' }).then(recordSummary),
  ])
  return { summary: projectSummary(data), records, weather: data.weather.today, photos: data.photos.slice(0, 3) }
}

module.exports = { loadProjectHome }
