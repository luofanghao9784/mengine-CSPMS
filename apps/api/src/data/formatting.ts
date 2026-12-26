import { z } from 'zod';

// 仅保存正文中的 UTF-16 样式区间，不接收 HTML 或 CSS。
const range = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
  bold: z.literal(true).optional(),
  italic: z.literal(true).optional(),
  underline: z.literal(true).optional(),
  strike: z.literal(true).optional(),
}).strict();

export const formattingSchema = z.record(
  z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u),
  z.array(range).max(2000).refine((ranges) => ranges.every((item, index) =>
    item.from >= (ranges[index - 1]?.to ?? 0) && item.from < item.to
    && (item.bold || item.italic || item.underline || item.strike))),
).refine((fields) => Object.keys(fields).length <= 100);

export type Formatting = z.infer<typeof formattingSchema>;

export function documentFormatting(formatting: Formatting | undefined, fields: object): Formatting | null {
  if (!formatting) return null;
  const valid: Formatting = {};
  for (const [key, spans] of Object.entries(formatting)) {
    const text: unknown = Reflect.get(fields, key);
    if (typeof text === 'string' && spans.length && spans.every((span) => span.to <= text.trim().length)) {
      valid[key] = spans;
    }
  }
  return Object.keys(valid).length ? valid : null;
}
