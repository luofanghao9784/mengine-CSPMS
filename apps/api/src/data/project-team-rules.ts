import { z } from 'zod';
import type { ProjectPosition } from './types.ts';

export interface TeamMember {
  readonly id: string;
  readonly name: string;
  readonly position: Exclude<ProjectPosition, 'external'>;
}

export interface TeamDuty {
  readonly id: string;
  readonly specialty: string;
  leadId: string | null;
  readonly assistantIds: string[];
  needsReview: boolean;
}

export interface TeamArea {
  readonly id: string;
  readonly name: string;
  readonly scopes: TeamDuty[];
}

export interface TeamContent {
  readonly members: TeamMember[];
  readonly areas: TeamArea[];
}

export class TeamError extends Error {
  constructor(status: 400 | 403 | 409, message: string) {
    super(message);
    this.status = status;
  }
  readonly status: 400 | 403 | 409;
}

const label = (length: number) => z.string().normalize('NFKC').trim().min(1).max(length)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
const key = (value: string) => value.replace(/\s/gu, '').toLowerCase();
const version = z.string().regex(/^[a-f0-9]{64}$/u);
const id = z.uuid().toLowerCase();

export const teamChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('area'), version, areaId: id.nullable(), name: label(40),
    specialties: z.array(label(24)).min(1).max(32),
  }),
  z.strictObject({ action: z.literal('retire'), version, areaId: id }),
  z.strictObject({
    action: z.literal('assign'), version, scopeId: id,
    leadId: id.nullable(), assistantIds: z.array(id).max(200),
  }),
]);
export type TeamChange = z.infer<typeof teamChange>;

export function teamSummary(content: TeamContent) {
  const scopes = content.areas.flatMap((area) => area.scopes);
  return {
    memberCount: content.members.length,
    requiredCount: scopes.length,
    vacantCount: scopes.filter((item) => !item.leadId).length,
    reviewCount: scopes.filter((item) => item.needsReview).length,
  };
}

/** 区域、专业和成员都必须在当前项目的最新视图里校验，客户端不能自行指定任职或权限。 */
export function validateTeamChange(team: TeamContent, change: TeamChange): void {
  if (change.action === 'assign') {
    if (!team.areas.some((area) => area.scopes.some((item) => item.id === change.scopeId))) {
      throw new TeamError(400, '请选择本项目有效的分工范围');
    }
    const ids = change.leadId ? [change.leadId, ...change.assistantIds] : change.assistantIds;
    if (new Set(ids).size !== ids.length) throw new TeamError(400, '主责人和协作人不能重复');
    const eligible = new Set(team.members.map((member) => member.id));
    if (ids.some((value) => !eligible.has(value))) throw new TeamError(400, '只能选择本项目在册监理人员');
    return;
  }
  if (change.areaId && !team.areas.some((area) => area.id === change.areaId)) {
    throw new TeamError(400, '请选择本项目有效的区域');
  }
  if (change.action === 'retire') return;

  const subjects = new Set(change.specialties.map(key));
  if (subjects.size !== change.specialties.length) throw new TeamError(400, '专业名称不能重复');
  const name = key(change.name);
  if (name === '全项目' && change.name !== name) throw new TeamError(400, '请使用“全项目”作为整体范围名称');
  for (const area of team.areas) {
    if (area.id === change.areaId) continue;
    if (key(area.name) === name) throw new TeamError(400, '该区域已存在');
    for (const duty of area.scopes) {
      if (!subjects.has(key(duty.specialty))) continue;
      if (!change.specialties.includes(duty.specialty)) {
        throw new TeamError(400, '已有相同专业，请直接选用“' + duty.specialty + '”');
      }
      if (area.name === '全项目' || name === '全项目') {
        throw new TeamError(400, duty.specialty + '已在“' + area.name + '”设置，请先调整原范围');
      }
    }
  }
}
