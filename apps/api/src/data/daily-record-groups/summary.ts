/** F-40 摘要取值的小工具，避免每个分组各写一份。 */

import type { DailyRecordContent } from './types.ts';

export function contentText(content: DailyRecordContent, key: string): string {
  const value = content[key];
  return typeof value === 'string' ? value : '';
}

export function booleanText(value: unknown): string {
  return value === true ? '是' : '否';
}