/**
 * 通用脱敏工具：值级脱敏、按字段路径的记录脱敏、日志脱敏。
 *
 * 本模块不包含任何业务字段名，也不依赖 `apps/*`；具体字段与角色由调用方传入。
 * 行为说明见同目录 `README.md`。
 */

/** 保留首尾、遮罩中间的策略。 */
export interface KeepEndsPolicy {
  readonly kind: 'keep-ends';
  /** 保留开头的字符数。 */
  readonly keepStart: number;
  /** 保留结尾的字符数。 */
  readonly keepEnd: number;
  /** 遮罩字符，默认 `*`；必须是单个字符。 */
  readonly maskChar?: string;
}

/** 整体替换的策略：值非空就替换成一段固定文案。 */
export interface FullPolicy {
  readonly kind: 'full';
  /** 替换后的文案，默认 `***`；不能是空串。 */
  readonly mask?: string;
}

export type RedactPolicy = KeepEndsPolicy | FullPolicy;

/** 手机号：保留前 3 位与后 4 位。 */
export const PHONE_POLICY: KeepEndsPolicy = Object.freeze({
  kind: 'keep-ends',
  keepStart: 3,
  keepEnd: 4,
});

/** 姓名：只保留姓（第一个字符）。 */
export const NAME_POLICY: KeepEndsPolicy = Object.freeze({
  kind: 'keep-ends',
  keepStart: 1,
  keepEnd: 0,
});

/** 身份证号：只保留后 6 位。 */
export const ID_CARD_POLICY: KeepEndsPolicy = Object.freeze({
  kind: 'keep-ends',
  keepStart: 0,
  keepEnd: 6,
});

/** 整体遮罩策略。 */
export const FULL_MASK_POLICY: FullPolicy = Object.freeze({ kind: 'full' });

/** 整体遮罩时统一的占位文案。 */
export const FULL_MASK_TEXT = '***';

const DEFAULT_MASK_CHAR = '*';
const LOG_SENSITIVE_KEY = /password|token|secret|authorization/i;

/**
 * 按策略脱敏单个值。
 *
 * - `null` / `undefined` 原样返回，空串返回空串；
 * - 字符串原样参与遮罩；数字与 bigint 先转成十进制文本再遮罩；
 * - 其余类型（布尔、对象、数组、symbol、函数）抛 `TypeError`，不静默放过。
 */
export function redact(value: unknown, policy: RedactPolicy): string | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }
  return applyPolicy(toText(value), policy);
}

/** 手机号脱敏：保留前 3 位与后 4 位，如 `138****8000`。 */
export function redactPhone(value: unknown): string | null | undefined {
  return redact(value, PHONE_POLICY);
}

/** 姓名脱敏：只保留姓，如 `张三` → `张*`。 */
export function redactName(value: unknown): string | null | undefined {
  return redact(value, NAME_POLICY);
}

/** 身份证号脱敏：只保留后 6 位，如 `******123456`。 */
export function redactIdCard(value: unknown): string | null | undefined {
  return redact(value, ID_CARD_POLICY);
}

/**
 * 单个字段的脱敏规则。
 *
 * `summaryPaths` 声明「由明细推导出来的汇总字段」（金额汇总、合计等）：只要该规则的
 * 明细字段里有一个对当前调用方不可见，这些汇总字段就整体替换成 `***`，避免用合计
 * 反推被遮住的明细。
 */
export interface FieldPolicy {
  readonly policy: RedactPolicy;
  readonly summaryPaths?: readonly string[];
}

/** 字段路径 → 规则；可以直接写策略，也可以写带 `summaryPaths` 的规则对象。 */
export type FieldPolicyMap = Readonly<Record<string, RedactPolicy | FieldPolicy>>;

/** 脱敏上下文：由调用方按角色与数据范围决定某个字段路径能否看到明文。 */
export interface RedactContext {
  /**
   * 字段路径是否可见明文；路径用 `.` 连接，数组下标写成数字，如 `items.0.contact`。
   * 不提供该函数时一律按不可见处理（失败即脱敏）。
   */
  readonly canSeePlaintext?: (fieldPath: string) => boolean;
}

type PathPattern = readonly string[];

interface CompiledRule {
  readonly policy: RedactPolicy;
  readonly detailPatterns: readonly PathPattern[];
  readonly summaryPatterns: readonly PathPattern[];
}

/**
 * 按字段路径脱敏一条记录，返回新记录，**不修改入参**。
 *
 * - 未在 `policyByFieldPath` 里声明的字段原样保留，本函数不做字段名猜测；
 * - 规则在**每个节点**上判定，不只是叶子：规则路径命中对象或数组时，不可见则整个容器
 *   替换成 `***` 且不再递归（失败即脱敏），可见则深拷贝后原样返回；
 * - 命中字符串按策略遮罩；命中数字与 bigint 时：整体遮罩策略直接返回遮罩文案，保留型策略
 *   整体替换成 `***`（保留部分位数无法保证不泄露）；
 * - 命中的 `null` / `undefined` 原样保留；命中的布尔等无法脱敏的类型抛 `TypeError`；
 * - 未命中规则的容器按下标/逐键深拷贝，`Date` 等非普通对象按叶子处理；
 * - 循环引用抛 `RangeError`。
 *
 * 字段路径写法：`a.b.c` 逐层匹配；`items[].contact` 与 `items.*.contact` 匹配任意下标；
 * `**.contact` 匹配任意深度下的 `contact`。汇总字段优先于明细字段匹配。
 */
export function redactRecord<T extends Record<string, unknown>>(
  record: T,
  policyByFieldPath: FieldPolicyMap,
  ctx: RedactContext = {},
): Record<string, unknown> {
  const rules = compileRules(policyByFieldPath);
  const isVisible = (path: PathPattern): boolean =>
    ctx.canSeePlaintext?.(path.join('.')) === true;
  const nodePaths = collectNodePaths(record);
  const hiddenDetail = rules.map((rule) =>
    nodePaths.some((path) => matchesAny(rule.detailPatterns, path) && !isVisible(path)),
  );

  return rebuild(record, [], rules, hiddenDetail, isVisible) as Record<string, unknown>;
}

/**
 * 日志脱敏：递归复制入参，把键名含 `password` / `token` / `secret` / `authorization`
 * （不区分大小写）的值整体替换成 `***`，其余键的值原样保留。
 *
 * - 数组逐项、普通对象逐键处理，`Date` 复制一份；
 * - 其它对象（`Map`、类实例等）替换成 `[未支持的对象：构造函数名]`，不猜测内部结构；
 * - 循环引用替换成 `[循环引用]`。
 */
export function redactForLog(value: unknown): unknown {
  return redactLogNode(value, new WeakSet<object>());
}

function toText(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
    case 'bigint':
      return String(value);
    default:
      throw new TypeError(`脱敏只接受字符串、数字或 bigint，收到 ${typeof value}`);
  }
}

function applyPolicy(text: string, policy: RedactPolicy): string {
  if (text.length === 0) {
    return '';
  }
  if (policy.kind === 'full') {
    const mask = policy.mask ?? FULL_MASK_TEXT;
    if (mask.length === 0) {
      throw new RangeError('整体遮罩的文案不能为空');
    }
    return mask;
  }

  const { keepStart, keepEnd } = policy;
  if (!Number.isInteger(keepStart) || keepStart < 0 || !Number.isInteger(keepEnd) || keepEnd < 0) {
    throw new RangeError(`保留位数必须是非负整数，收到 keepStart=${keepStart}、keepEnd=${keepEnd}`);
  }
  const maskChar = policy.maskChar ?? DEFAULT_MASK_CHAR;
  if ([...maskChar].length !== 1) {
    throw new RangeError(`maskChar 必须是单个字符，收到「${maskChar}」`);
  }
  if (text.length <= keepStart + keepEnd) {
    return maskChar.repeat(text.length);
  }
  const head = text.slice(0, keepStart);
  const tail = keepEnd === 0 ? '' : text.slice(-keepEnd);
  return `${head}${maskChar.repeat(text.length - keepStart - keepEnd)}${tail}`;
}

function compileRules(policyByFieldPath: FieldPolicyMap): CompiledRule[] {
  return Object.entries(policyByFieldPath).map(([fieldPath, entry]) => {
    const rule: FieldPolicy = 'policy' in entry ? entry : { policy: entry };
    return {
      policy: rule.policy,
      detailPatterns: [parsePath(fieldPath)],
      summaryPatterns: (rule.summaryPaths ?? []).map(parsePath),
    };
  });
}

function parsePath(fieldPath: string): PathPattern {
  if (fieldPath.length === 0) {
    throw new RangeError('字段路径不能为空');
  }
  return fieldPath.split('.').flatMap((raw) => {
    const wildcard = raw.endsWith('[]');
    const segment = wildcard ? raw.slice(0, -2) : raw;
    if (segment.length === 0) {
      throw new RangeError(`字段路径「${fieldPath}」含空层级`);
    }
    return wildcard ? [segment, '*'] : [segment];
  });
}

function matchesAny(patterns: readonly PathPattern[], path: PathPattern): boolean {
  return patterns.some((pattern) => matchesPath(pattern, path));
}

function matchesPath(pattern: PathPattern, path: PathPattern): boolean {
  const head = pattern[0];
  if (head === undefined) {
    return path.length === 0;
  }
  const rest = pattern.slice(1);
  if (head === '**') {
    for (let skip = 0; skip <= path.length; skip += 1) {
      if (matchesPath(rest, path.slice(skip))) {
        return true;
      }
    }
    return false;
  }
  const segment = path[0];
  if (segment === undefined || (head !== '*' && head !== segment)) {
    return false;
  }
  return matchesPath(rest, path.slice(1));
}

/** 收集记录里**每个节点**的路径（含容器本身），用于判断某条规则命中的明细是否不可见。 */
function collectNodePaths(
  value: unknown,
  path: PathPattern = [],
  seen: WeakSet<object> = new WeakSet<object>(),
): PathPattern[] {
  const out: PathPattern[] = [path];
  if (!isContainer(value)) {
    return out;
  }
  if (seen.has(value)) {
    throw new RangeError('redactRecord 不支持循环引用的记录');
  }
  seen.add(value);
  for (const [key, child] of childEntries(value)) {
    out.push(...collectNodePaths(child, [...path, key], seen));
  }
  seen.delete(value);
  return out;
}

function rebuild(
  value: unknown,
  path: PathPattern,
  rules: readonly CompiledRule[],
  hiddenDetail: readonly boolean[],
  isVisible: (path: PathPattern) => boolean,
): unknown {
  // 规则命中当前节点（含容器）时先判定：不可见整体替换，可见原样深拷贝，都不再往下递归。
  const decision = resolveRule(path, rules, hiddenDetail, isVisible);
  if (decision.kind === 'mask') {
    return maskValue(value, path, decision.policy);
  }
  if (decision.kind === 'return-masked') {
    return decision.masked;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      rebuild(item, [...path, String(index)], rules, hiddenDetail, isVisible),
    );
  }
  if (isPlainObject(value)) {
    const copied: Record<string, unknown> = {};
    for (const [key, child] of childEntries(value)) {
      copied[key] = rebuild(child, [...path, key], rules, hiddenDetail, isVisible);
    }
    return copied;
  }
  return copyLeaf(value);
}

type RuleDecision =
  | { readonly kind: 'skip' }
  | { readonly kind: 'mask'; readonly policy: RedactPolicy }
  | { readonly kind: 'return-masked'; readonly masked: string };

/**
 * 判定某个节点的处理方式。
 *
 * - 未命中任何规则、或命中了但当前调用方可见：`skip`，交给调用方继续递归或深拷贝；
 * - 命中汇总字段且明细有不可见：`return-masked`，整体替换成 `***`；
 * - 命中明细字段且不可见：`mask`，容器与标量都由 `maskValue` 决定输出。
 *
 * 汇总字段优先于明细字段匹配，避免同一节点同时命中两类规则时结果不确定。
 */
function resolveRule(
  path: PathPattern,
  rules: readonly CompiledRule[],
  hiddenDetail: readonly boolean[],
  isVisible: (path: PathPattern) => boolean,
): RuleDecision {
  const summaryIndex = rules.findIndex((rule) => matchesAny(rule.summaryPatterns, path));
  if (summaryIndex !== -1) {
    const someDetailHidden = hiddenDetail[summaryIndex] === true;
    return someDetailHidden || !isVisible(path)
      ? { kind: 'return-masked', masked: FULL_MASK_TEXT }
      : { kind: 'skip' };
  }

  const detailRule = rules.find((rule) => matchesAny(rule.detailPatterns, path));
  if (detailRule === undefined || isVisible(path)) {
    return { kind: 'skip' };
  }
  return { kind: 'mask', policy: detailRule.policy };
}

/**
 * 按规则输出命中节点的值。
 *
 * 容器（对象、数组）不可见时整体替换成 `***`，不递归、不暴露内部结构；可见的容器不会走到
 * 这里（`resolveRule` 已返回 `skip`）。标量按策略处理：字符串按策略遮罩，`null` /
 * `undefined` 原样保留，整体遮罩策略对任意非空值返回遮罩文案，保留型策略对数字与 bigint
 * 整体替换成 `***`（保留部分位数无法保证不泄露）。
 */
function maskValue(value: unknown, path: PathPattern, policy: RedactPolicy): unknown {
  if (isContainer(value)) {
    return FULL_MASK_TEXT;
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return applyPolicy(value, policy);
  }
  if (policy.kind === 'full') {
    return policy.mask ?? FULL_MASK_TEXT;
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return FULL_MASK_TEXT;
  }
  throw new TypeError(`字段「${path.join('.')}」命中了脱敏策略，但值类型 ${typeof value} 无法脱敏`);
}

function redactLogNode(value: unknown, seen: WeakSet<object>): unknown {
  if (isContainer(value)) {
    if (seen.has(value)) {
      return '[循环引用]';
    }
    seen.add(value);
    const copied = redactLogChildren(value, seen);
    seen.delete(value);
    return copied;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (typeof value === 'object' && value !== null) {
    return `[未支持的对象：${value.constructor.name}]`;
  }
  return value;
}

function redactLogChildren(
  value: Record<string, unknown> | unknown[],
  seen: WeakSet<object>,
): Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) {
    return value.map((item) => redactLogNode(item, seen));
  }
  const copied: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    copied[key] = LOG_SENSITIVE_KEY.test(key) ? FULL_MASK_TEXT : redactLogNode(child, seen);
  }
  return copied;
}

function copyLeaf(value: unknown): unknown {
  return value instanceof Date ? new Date(value.getTime()) : value;
}

function childEntries(value: object): [string, unknown][] {
  return Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value);
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return Array.isArray(value) || isPlainObject(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
