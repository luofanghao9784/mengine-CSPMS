/**
 * 按角色组合的测试表框架。
 *
 * 角色名与资源名一律由调用方以泛型参数传入，本模块不写死任何角色名或业务资源名。
 * 行为说明见同目录 `README.md`。
 */

/** 用例方向：有权限（allow）与无权限（deny）。 */
export type RoleMatrixEffect = 'allow' | 'deny';

/** 单条用例。 */
export interface RoleMatrixCase<Role extends string, Resource extends string> {
  /** 用例名称，写进表格行，便于定位失败；同一表格内不能重复。 */
  readonly name: string;
  readonly role: Role;
  readonly resource: Resource;
  readonly effect: RoleMatrixEffect;
}

/** `defineRoleMatrix` 的入参。 */
export interface RoleMatrixConfig<Role extends string, Resource extends string> {
  /** 表格名，可省略；省略时按资源与角色生成，如 `权限矩阵：资源A / 资源B × 角色甲 / 角色乙`。 */
  readonly table?: string;
  readonly roles: readonly Role[];
  readonly resources: readonly Resource[];
  readonly cases: readonly RoleMatrixCase<Role, Resource>[];
}

/** 一行可读表格：`[allow] 角色 → 资源：用例名`。 */
export interface RoleMatrixRow {
  readonly label: string;
  readonly effect: RoleMatrixEffect;
  readonly role: string;
  readonly resource: string;
  readonly caseName: string;
}

/** 校验通过的权限矩阵。 */
export interface RoleMatrix<Role extends string, Resource extends string> {
  /** 表格名，可直接作为 `describe` 标题。 */
  readonly table: string;
  /** 用例行，顺序与入参一致，可直接交给 `it.each`。 */
  readonly rows: readonly RoleMatrixRow[];
  /** 按行取回原始用例，下标与 `rows` 对齐。 */
  readonly cases: readonly RoleMatrixCase<Role, Resource>[];
}

/** 权限矩阵配置不合法时抛出；`problems` 列出全部问题，不只报第一条。 */
export class RoleMatrixError extends Error {
  readonly problems: readonly string[];

  constructor(table: string, problems: readonly string[]) {
    super(`权限矩阵「${table}」不合法：${problems.join('；')}`);
    this.name = 'RoleMatrixError';
    this.problems = problems;
  }
}

/**
 * 定义并校验一个角色 × 资源的权限矩阵。
 *
 * 校验项：
 * - 角色、资源、用例都不能为空；显式给出表格名时不能是空串；
 * - 角色与资源不能重复；
 * - 每条用例的角色、资源必须已声明；同一表格内用例名不能重复；
 * - **每个资源都至少有一条 `allow` 与一条 `deny` 用例**，缺任何一方都直接抛错。
 *
 * 校验失败抛 `RoleMatrixError`，不做降级处理。
 */
export function defineRoleMatrix<Role extends string, Resource extends string>(
  config: RoleMatrixConfig<Role, Resource>,
): RoleMatrix<Role, Resource> {
  const problems = validate(config);
  const table = config.table ?? buildTableName(config);
  if (problems.length > 0) {
    throw new RoleMatrixError(table, problems);
  }
  return {
    table,
    rows: config.cases.map((item) => ({
      label: `[${item.effect}] ${item.role} → ${item.resource}：${item.name}`,
      effect: item.effect,
      role: item.role,
      resource: item.resource,
      caseName: item.name,
    })),
    cases: [...config.cases],
  };
}

function buildTableName<Role extends string, Resource extends string>(
  config: RoleMatrixConfig<Role, Resource>,
): string {
  return `权限矩阵：${config.resources.join(' / ')} × ${config.roles.join(' / ')}`;
}

function validate<Role extends string, Resource extends string>(
  config: RoleMatrixConfig<Role, Resource>,
): string[] {
  const problems: string[] = [];
  if (config.table !== undefined && config.table.trim().length === 0) {
    problems.push('表格名不能为空');
  }
  if (config.roles.length === 0) {
    problems.push('角色列表不能为空');
  }
  if (config.resources.length === 0) {
    problems.push('资源列表不能为空');
  }
  if (config.cases.length === 0) {
    problems.push('用例列表不能为空');
  }

  problems.push(...findDuplicates('角色', config.roles));
  problems.push(...findDuplicates('资源', config.resources));
  problems.push(...findDuplicates('用例名', config.cases.map((item) => item.name)));

  const declaredRoles = new Set<string>(config.roles);
  const declaredResources = new Set<string>(config.resources);
  for (const item of config.cases) {
    if (!declaredRoles.has(item.role)) {
      problems.push(`用例「${item.name}」使用了未声明的角色「${item.role}」`);
    }
    if (!declaredResources.has(item.resource)) {
      problems.push(`用例「${item.name}」使用了未声明的资源「${item.resource}」`);
    }
  }

  for (const resource of config.resources) {
    const effects = new Set(
      config.cases
        .filter((item) => item.resource === resource)
        .map((item) => item.effect),
    );
    if (!effects.has('allow')) {
      problems.push(`资源「${resource}」缺少 allow 用例`);
    }
    if (!effects.has('deny')) {
      problems.push(`资源「${resource}」缺少 deny 用例`);
    }
  }

  return problems;
}

function findDuplicates(label: string, values: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) {
      duplicates.add(value);
    }
    seen.add(value);
  }
  return [...duplicates].map((value) => `${label}「${value}」重复声明`);
}
