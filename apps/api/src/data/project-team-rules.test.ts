import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { teamChange, teamSummary, validateTeamChange, type TeamContent } from './project-team-rules.ts';

const version = 'a'.repeat(64);
const person = randomUUID();
const areaId = randomUUID();
const scopeId = randomUUID();
const team: TeamContent = {
  members: [{ id: person, name: '测试-监理员', position: 'inspector' }],
  areas: [{
    id: areaId, name: '测试-一区',
    scopes: [
      { id: scopeId, specialty: '机电', leadId: null, assistantIds: [person], needsReview: false },
      { id: randomUUID(), specialty: '土建', leadId: person, assistantIds: [], needsReview: true },
    ],
  }],
};
const area = { action: 'area', name: '测试-二区', areaId: null, specialties: ['安全'], version } as const;
const assignment = { action: 'assign', scopeId, leadId: null, assistantIds: [], version } as const;

describe('项目团队分工规则', () => {
  it('空白项目不产生空缺，有协作无主责仍计空缺，复核与空缺分别计数', () => {
    expect(teamSummary({ areas: [], members: team.members })).toEqual({
      memberCount: 1, requiredCount: 0, vacantCount: 0, reviewCount: 0,
    });
    expect(teamSummary(team)).toEqual({ memberCount: 1, requiredCount: 2, vacantCount: 1, reviewCount: 1 });
  });
  it('允许整体覆盖不同专业、修改自身、暂时留空，规范全角和首尾空白', () => {
    const scoped = teamChange.parse({ ...area, name: ' 全项目 ', specialties: [' ＢＩＭ '] });
    expect(scoped).toEqual({ ...area, name: '全项目', specialties: ['BIM'] });
    for (const change of [scoped, { ...area, areaId, name: '测试-一区' }, assignment]) {
      expect(() => validateTeamChange(team, teamChange.parse(change))).not.toThrow();
    }
    expect(teamChange.safeParse({ ...area, name: '测'.repeat(40), specialties: ['测'.repeat(24)] }).success).toBe(true);
  });
  it('允许独立的区域和专业，拒绝重复关联和全项目范围重叠', () => {
    const input = { action: 'specialty', version, name: '测试-专业', specialtyId: null, areaIds: [] };
    const whole = { id: randomUUID(), name: '全项目', scopes: [] };
    const current = { ...team, areas: [...team.areas, whole] };
    expect(teamChange.parse({ ...area, specialties: [] })).toEqual({ ...area, specialties: [] });
    expect(teamChange.parse(input)).toEqual(input);
    for (const [ids, message] of [
      [[areaId, areaId], '不能重复'], [[randomUUID()], '有效的区域'], [[areaId, whole.id], '不能同时选择'],
    ] as const) {
      expect(() => validateTeamChange(current, teamChange.parse({ ...input, areaIds: ids }))).toThrow(message);
    }
  });
  it.each([
    { action: 'addMember', version, position: 'chief_supervisor', tenantMemberId: person },
    { action: 'position', version, position: 'external', memberId: person },
    { action: 'position', version, position: 'inspector', memberId: person, destinationProjectId: areaId },
    { ...area, name: ' ' }, { ...area, name: '测'.repeat(41) },
    { ...area, specialties: null }, { ...area, specialties: ['测'.repeat(25)] },
    { ...area, specialties: ['测\n试'] }, { ...area, name: '测\u200b试' },
    { ...area, tenantId: randomUUID() }, { ...area, version: '' }, { ...assignment, leadId: '测试' },
    { ...assignment, assistantIds: Array.from({length: 201}, () => randomUUID()) },
  ])('拒绝非法字段或越界输入 %#', (input) => {
    expect(teamChange.safeParse(input).success).toBe(false);
  });
  it.each([
    [{ ...area, name: '测试- 一区' }, '该区域已存在'],
    [{ ...area, name: '全项目', specialties: ['机电'] }, '机电已在“测试-一区”设置'],
    [{ ...area, specialties: ['机 电'] }, '已有相同专业'],
    [{ ...area, specialties: ['BIM', 'ｂ ｉ ｍ'] }, '专业名称不能重复'],
    [{ ...area, areaId: randomUUID() }, '请选择本项目有效的区域'],
    [{ ...assignment, scopeId: randomUUID() }, '请选择本项目有效的分工范围'],
    [{ ...assignment, leadId: person, assistantIds: [person] }, '主责人和协作人不能重复'],
    [{ ...assignment, assistantIds: [person, person] }, '主责人和协作人不能重复'],
    [{ ...assignment, leadId: randomUUID() }, '只能选择本项目在册监理人员'],
  ] as const)('拒绝冲突 #%#', (change, error) => {
    expect(() => validateTeamChange(team, teamChange.parse(change))).toThrow(error);
  });
});
