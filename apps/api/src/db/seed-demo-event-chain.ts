import { expect } from 'vitest';

import type { ProjectStatusEventRecord } from '../data/project-status.ts';
import type { ProjectStatus } from '../data/types.ts';

/** 验收第 8 条：项目状态事件链与 projects.status 一致。 */
export function assertProjectStatusEventChain(
  events: readonly Pick<ProjectStatusEventRecord, 'fromStatus' | 'toStatus'>[],
  projectStatus: ProjectStatus,
  targetStatus: ProjectStatus,
): void {
  expect(projectStatus).toBe(targetStatus);
  if (targetStatus === 'pending_approval') {
    expect(events).toHaveLength(0);
    return;
  }
  expect(events.length).toBeGreaterThan(0);
  expect(events[0]!.fromStatus).toBe('pending_approval');
  for (let index = 0; index < events.length - 1; index += 1) {
    expect(events[index]!.toStatus).toBe(events[index + 1]!.fromStatus);
  }
  const last = events.at(-1);
  expect(last).toBeDefined();
  expect(last!.toStatus).toBe(projectStatus);
}