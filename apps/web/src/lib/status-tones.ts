/**
 * 状态 → 语义色映射（F-06，F-35 增补公司成员启用状态）。
 *
 * 收录项目状态五种、审批状态两种，以及公司成员启用/停用两种。
 * 公司成员的「启用/停用」也会进入全局 `STATUS_TONE` 映射：启用=emerald、停用=gray；
 * 后续若有其它模块复用同名文案但需要不同语义，应另建独立映射，不要改这里的全局结果。
 * 未收录的状态一律落到中性色 gray，调用方不需要自己兜底，也不会抛错。
 */

export type Tone = 'amber' | 'violet' | 'emerald' | 'sky' | 'gray' | 'rose'

export const PROJECT_STATUSES = ['待审批', '商议中', '进行中', '结束申请中', '已结束'] as const
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

export const APPROVAL_STATUSES = ['已通过', '已退回'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

/** 公司成员启用状态（F-35）。 */
export const MEMBER_STATUSES = ['启用', '停用'] as const
export type MemberStatus = (typeof MEMBER_STATUSES)[number]

/** 未知状态使用的中性色。 */
export const NEUTRAL_TONE: Tone = 'gray'

export const projectStatusTone: Record<ProjectStatus, Tone> = {
  待审批: 'amber',
  商议中: 'violet',
  进行中: 'emerald',
  结束申请中: 'sky',
  已结束: 'gray',
}

export const approvalStatusTone: Record<ApprovalStatus, Tone> = {
  已通过: 'emerald',
  已退回: 'rose',
}

export const memberStatusTone: Record<MemberStatus, Tone> = {
  启用: 'emerald',
  停用: 'gray',
}

const STATUS_TONE = new Map<string, Tone>([
  ...Object.entries(projectStatusTone),
  ...Object.entries(approvalStatusTone),
  ...Object.entries(memberStatusTone),
])

export function isKnownStatus(status: string): boolean {
  return STATUS_TONE.has(status)
}

/** 状态对应的语义色；未收录的状态返回 NEUTRAL_TONE。 */
export function toneForStatus(status: string): Tone {
  return STATUS_TONE.get(status) ?? NEUTRAL_TONE
}

/** 标签本体：浅底 + 深字 + 同色系 20% 描边。 */
export const toneClass: Record<Tone, string> = {
  amber: 'bg-tone-amber-bg text-tone-amber-fg ring-amber-600/25',
  violet: 'bg-tone-violet-bg text-tone-violet-fg ring-violet-600/25',
  emerald: 'bg-tone-emerald-bg text-tone-emerald-fg ring-emerald-600/25',
  sky: 'bg-tone-sky-bg text-tone-sky-fg ring-sky-600/25',
  gray: 'bg-tone-gray-bg text-tone-gray-fg ring-slate-500/25',
  rose: 'bg-tone-rose-bg text-tone-rose-fg ring-rose-600/25',
}

export const toneDot: Record<Tone, string> = {
  amber: 'bg-tone-amber-dot',
  violet: 'bg-tone-violet-dot',
  emerald: 'bg-tone-emerald-dot',
  sky: 'bg-tone-sky-dot',
  gray: 'bg-tone-gray-dot',
  rose: 'bg-tone-rose-dot',
}
