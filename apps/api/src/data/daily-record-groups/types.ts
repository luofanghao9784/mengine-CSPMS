/**
 * F-40 每日记录分组模块类型。
 *
 * 每个分组一个模块文件，注册表 `daily-records-catalog.ts` 按顺序列出全部 12 个分组。
 * 已实现的分组提供 `schema` 与 `summary`；尚未接入的分组只提供代码与中文名占位。
 */

import type { z } from 'zod';

/** 记录 content 是严格校验后的普通对象。 */
export type DailyRecordContent = Readonly<Record<string, unknown>>;

/**
 * F-70 记录公共尾部能力。
 *
 * 立达各子表单并非都有完整的「工作联系单 / 通知单、上传文件、上传图片、水印内容」四项；
 * 未配置的子表单默认四项全有，只有例外写在子类型模块上。
 * `noticeForm` 同时控制工作联系单与通知单（立达同一位置，一起显隐）。
 */
export interface DailyRecordTailCapability {
  readonly noticeForm: boolean;
  readonly files: boolean;
  readonly images: boolean;
  readonly watermark: boolean;
}

/**
 * F-71 子表单自带的命名上传框（立达口径：每个框按钮文字都是「上传文件」，
 * 单框最多 3 个文件，保存时按字段分别归档到指定立达目录）。
 *
 * `archiveFolderCode` 为 null 表示该字段不归档；暂存与不归档字段都不产生副本。
 */
export interface DailyRecordUploadField {
  readonly code: string;
  readonly label: string;
  readonly kind: 'file' | 'image';
  readonly max: number;
  readonly archiveFolderCode: string | null;
}

export interface DailyRecordSubTypeModule {
  readonly code: string;
  readonly label: string;
  readonly schema: z.ZodType;
  readonly summary: (content: DailyRecordContent) => string;
  /** F-70 尾部能力例外；缺省表示四项全有。 */
  readonly tail?: DailyRecordTailCapability;
  /** F-71 专用上传字段；缺省表示该子表单没有专用上传。 */
  readonly uploads?: readonly DailyRecordUploadField[];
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