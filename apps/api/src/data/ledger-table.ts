/**
 * F-62 表格型台账（质量/安全通知单、施工单位人员）共用的表头、日期与分页口径。
 *
 * 日期一律按立达口径用 Asia/Shanghai 取日历日；通知单编号取创建时间的
 * `yyyyMMddHHmm`，其余日期显示为 `yyyy.MM.dd`。
 */

import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 表格型台账明细的分页与日期筛选；`today` 仅供用例固定「今天」。 */
export interface LedgerTableFilter {
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
  readonly today?: string;
}

export interface LedgerTableResult {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly total: number;
  readonly projectName: string;
}

export function latestDate(left: Date | null, right: Date | null): Date | null {
  if (left === null) return right;
  if (right === null) return left;
  return left.getTime() >= right.getTime() ? left : right;
}

/** 上海时区的「今天」，格式 `YYYY-MM-DD`。 */
export function shanghaiToday(now: Date = new Date()): string {
  return new Date(now.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` → `YYYY.MM.DD`；空值显示为空串（表格里不编造占位）。 */
export function formatDotDate(value: string | null): string {
  if (value === null || value.length < 10) return '';
  return value.slice(0, 10).replace(/-/gu, '.');
}

/** 通知单编号：单据创建时间（Asia/Shanghai）的 `yyyyMMddHHmm`。 */
export function formatNoticeNumber(createdAt: Date): string {
  return new Date(createdAt.getTime() + SHANGHAI_OFFSET_MS)
    .toISOString()
    .slice(0, 16)
    .replace(/[-:T]/gu, '');
}

/**
 * 我方口径：累计在场时间（天）=（离场时间，未离场取当天）− 报审时间 + 1。
 * 立达该台账当前 0 行，算法未获取。
 */
export function inclusiveDays(reportDate: string, endDate: string): number {
  const start = Date.parse(`${reportDate.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${endDate.slice(0, 10)}T00:00:00Z`);
  return Math.round((end - start) / DAY_MS) + 1;
}

/** 台账 CSV 前两行要用的工程名称；跨公司/跨项目查不到时返回空串。 */
export async function findLedgerProjectName(
  db: Db,
  scope: ProjectScope,
): Promise<string> {
  const result = await db.query<{ name: string }>(
    `SELECT name FROM projects WHERE tenant_id = $1 AND id = $2`,
    [scope.tenantId, scope.projectId],
  );
  return result.rows[0]?.name ?? '';
}