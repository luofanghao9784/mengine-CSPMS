/**
 * F-40 每日记录分组模块类型。
 *
 * 每个分组一个模块文件，注册表 `daily-records-catalog.ts` 按顺序列出全部 12 个分组。
 * 已实现的分组提供 `schema` 与 `summary`；尚未接入的分组只提供代码与中文名占位。
 */

import type { z } from 'zod';

/** 记录 content 是严格校验后的普通对象。 */
export type DailyRecordContent = Readonly<Record<string, unknown>>;

export interface DailyRecordSubTypeModule {
  readonly code: string;
  readonly label: string;
  readonly schema: z.ZodType;
  readonly summary: (content: DailyRecordContent) => string;
}

export interface DailyRecordGroupModule {
  readonly code: string;
  readonly label: string;
  readonly subTypes: readonly DailyRecordSubTypeModule[];
}

/** 尚未接入的分组：只登记代码与中文名，供路由放行与迁移 CHECK 清单比对。 */
export interface PendingDailyRecordGroup {
  readonly code: string;
  readonly label: string;
  readonly pending: true;
  readonly subTypes: readonly { readonly code: string; readonly label: string }[];
}

export type DailyRecordGroupEntry = DailyRecordGroupModule | PendingDailyRecordGroup;