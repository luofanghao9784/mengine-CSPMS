import { describe, expect, it } from 'vitest';

import { assertProjectStatusEventChain } from './seed-demo-event-chain.ts';

describe('assertProjectStatusEventChain', () => {
  it('直改 status、无事件记录时应失败', () => {
    expect(() => assertProjectStatusEventChain([], 'in_progress', 'in_progress')).toThrow();
  });

  it('链条断裂时应失败', () => {
    expect(() =>
      assertProjectStatusEventChain(
        [
          { fromStatus: 'pending_approval', toStatus: 'negotiating' },
          { fromStatus: 'in_progress', toStatus: 'closing' },
        ],
        'closing',
        'closing',
      ),
    ).toThrow();
  });

  it('合法链条与终态应通过', () => {
    assertProjectStatusEventChain(
      [
        { fromStatus: 'pending_approval', toStatus: 'negotiating' },
        { fromStatus: 'negotiating', toStatus: 'in_progress' },
      ],
      'in_progress',
      'in_progress',
    );
  });
});