import { describe, expect, it } from 'vitest';

import { classifyAccessDeclaration } from './access-declaration.ts';

describe('classifyAccessDeclaration', () => {
  it('空对象与不完整声明判定为 invalid', () => {
    expect(classifyAccessDeclaration({}).kind).toBe('invalid');
    expect(classifyAccessDeclaration({ permission: 'company.member.manage' }).reason).toContain('scope');
    expect(classifyAccessDeclaration(undefined).reason).toContain('缺失');
  });

  it('合法声明可通过', () => {
    const ok = classifyAccessDeclaration({ authenticated: true });
    expect(ok.kind).toBe('ok');
  });
});