import { describe, expect, it } from 'vitest';

import { partyDeleteReasonMessage, type PartyDeleteReason } from './party-state.ts';

const REASONS: readonly PartyDeleteReason[] = ['contacts', 'project-members', 'workers'];

describe('F-97-7 删除单位原因文案', () => {
  it('三种原因分别给出本租户可理解的原因', () => {
    expect(partyDeleteReasonMessage('contacts')).toBe('该单位仍有外部联系人账号，不能删除');
    expect(partyDeleteReasonMessage('project-members')).toBe('该单位仍有启用的项目成员，不能删除');
    expect(partyDeleteReasonMessage('workers')).toBe('该单位仍有施工人员引用，不能删除');
  });

  it('文案是纯业务原因，不包含内部标识或 SQL 片段', () => {
    for (const reason of REASONS) {
      const message = partyDeleteReasonMessage(reason);
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/iu);
      expect(message).not.toMatch(/select|insert|update|delete\s|stack|trace/iu);
      expect(message).not.toContain('tenant_');
      expect(message).not.toContain('party_');
    }
  });
});