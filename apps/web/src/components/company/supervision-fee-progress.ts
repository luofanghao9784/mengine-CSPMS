/**
 * 监理费进度款的显示与输入换算。
 *
 * 全部用十进制字符串处理：分组、去末尾 0、上限比较都不经过浮点，
 * 避免 `Number(x) * 100` 这类写法引入误差。
 */

/** 与后端 `SUPERVISION_FEE_PROGRESS_MAX` 一致：999999999999.99 元。 */
export const SUPERVISION_FEE_PROGRESS_MAX_LABEL = "999,999,999,999.99"

const SUPERVISION_FEE_PROGRESS_MAX_WHOLE = "999999999999"
const INPUT_PATTERN = /^(\d+)(?:\.(\d{1,2}))?$/u

function stripLeadingZeros(whole: string): string {
  const stripped = whole.replace(/^0+(?=\d)/u, "")
  return stripped.length === 0 ? "0" : stripped
}

/** 去掉小数末尾的 0；全为 0 时返回空串（显示时不带小数点）。 */
function stripTrailingZeros(fraction: string): string {
  return fraction.replace(/0+$/u, "")
}

function splitAmount(value: string): { readonly whole: string; readonly fraction: string } {
  const [wholePart = "", fractionPart = ""] = value.split(".")
  return {
    whole: stripLeadingZeros(wholePart),
    fraction: stripTrailingZeros(fractionPart),
  }
}

/** 已保存值 → 输入框里的规范化文本：不带千分位，`1234.50` → `1234.5`，null → `0`。 */
export function supervisionFeeProgressInputValue(value: string | null): string {
  if (value === null) return "0"
  const { whole, fraction } = splitAmount(value.trim())
  return fraction.length === 0 ? whole : `${whole}.${fraction}`
}

/** 已保存值 → 卡片显示文本：整数部分千分位，去掉多余末尾 0；null 显示 `0`。 */
export function formatSupervisionFeeProgress(value: string | null): string {
  if (value === null) return "0"
  const { whole, fraction } = splitAmount(value.trim())
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ",")
  return fraction.length === 0 ? grouped : `${grouped}.${fraction}`
}

/** 两个已保存值是否等价：null 与 `0` / `0.00` 都视为 0。 */
export function supervisionFeeProgressEquals(
  left: string | null,
  right: string | null,
): boolean {
  return supervisionFeeProgressInputValue(left) === supervisionFeeProgressInputValue(right)
}

export type SupervisionFeeProgressInputResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string }

/**
 * 输入文本 → 规范十进制文本（不带千分位、去掉末尾 0）。
 *
 * - 空串按 0 处理；空白串（如 `"   "`）非法。
 * - 只接受非负十进制、最多 2 位小数；`1e3`、`abc`、`.5`、`5.`、负数均非法。
 * - 上限 999,999,999,999.99 元，用字符串长度与字典序比较。
 */
export function parseSupervisionFeeProgressInput(raw: string): SupervisionFeeProgressInputResult {
  if (raw === "") return { ok: true, value: "0" }
  const match = INPUT_PATTERN.exec(raw)
  if (match === null) {
    return { ok: false, message: "请输入有效金额，最多 2 位小数" }
  }
  const whole = stripLeadingZeros(match[1] ?? "")
  const fraction = stripTrailingZeros(match[2] ?? "")
  if (
    whole.length > SUPERVISION_FEE_PROGRESS_MAX_WHOLE.length ||
    (whole.length === SUPERVISION_FEE_PROGRESS_MAX_WHOLE.length &&
      whole > SUPERVISION_FEE_PROGRESS_MAX_WHOLE)
  ) {
    return { ok: false, message: `金额不能超过 ${SUPERVISION_FEE_PROGRESS_MAX_LABEL} 元` }
  }
  return { ok: true, value: fraction.length === 0 ? whole : `${whole}.${fraction}` }
}