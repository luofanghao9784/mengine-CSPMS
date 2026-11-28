import { describe, expect, it } from 'vitest';

import { classifyAccessDeclaration } from './access-declaration.ts';

describe('classifyAccessDeclaration', () => {
  it('空对象与不完整声明判定为 invalid', () => {
    expect(classifyAccessDeclaration({}).kind).toBe('invalid');
    const missingScope = classifyAccessDeclaration({ permission: 'company.member.manage' });
    expect(missingScope.kind).toBe('invalid');
    if (missingScope.kind === 'invalid') {
      expect(missingScope.reason).toContain('scope');
    }
    const missing = classifyAccessDeclaration(undefined);
    expect(missing.kind).toBe('invalid');
    if (missing.kind === 'invalid') {
      expect(missing.reason).toContain('缺失');
    }
  });

  it('合法声明可通过', () => {
    const ok = classifyAccessDeclaration({ authenticated: true });
    expect(ok.kind).toBe('ok');
  });
});