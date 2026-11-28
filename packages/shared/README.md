# @mengine/shared

跨端共享的纯函数与测试基础设施。本包只依赖 TypeScript 与 Vitest，不依赖 `apps/*`，也不包含
任何业务字段名或具体角色名；具体字段与角色一律由调用方传入。

导出两个模块：

- `src/redact.ts`：脱敏函数（值级、记录级、日志级）。
- `src/role-matrix.ts`：按角色组合的测试表框架 `defineRoleMatrix`。

## 引用方式

调用方一律走包名，不要用相对路径深入 `src/`：

```ts
import { redactForLog } from '@mengine/shared';
```

`package.json` 的 `exports` 只开放 `.` 一个出口，两条解析路径：

| 条件 | 指向 | 用途 |
| --- | --- | --- |
| `development` | `./src/index.ts` | 开发与测试：由 Node / Vite 直接加载源码，改完不用先构建 |
| `default` | `./dist/index.js` | 生产：`pnpm build` 产出的编译结果 |

`src/index.ts` 是唯一的公开入口，只重新导出上面两个模块已有的公开函数与类型，不含新逻辑。
入口内部的相对引用写成 `.ts`（供 `development` 条件直接加载），构建时由
`rewriteRelativeImportExtensions` 改写成 `.js`。

## 脱敏函数

### 值级脱敏

| 函数 | 策略 | 正常值示例 |
| --- | --- | --- |
| `redactPhone` | 保留前 3 位与后 4 位 | `13800000000` → `138****0000` |
| `redactName` | 只保留姓（第一个字符） | `张三` → `张*` |
| `redactIdCard` | 只保留后 6 位 | `110101199003071234` → `************071234` |
| `redact(value, policy)` | 通用：`keep-ends` 或 `full` | `redact('ABCDEFGH', { kind: 'keep-ends', keepStart: 2, keepEnd: 2 })` → `AB****GH` |

各类输入的行为：

| 输入 | 行为 |
| --- | --- |
| 正常字符串 | 按策略保留首尾、遮罩中间，遮罩字符默认 `*` |
| 空串 `''` | 返回空串，不产生遮罩字符 |
| `null` / `undefined` | 原样返回，不抛错、不转成字符串 |
| 极短值（长度 ≤ 保留位数之和） | 整体遮罩，一个字符都不保留，如 `redactPhone('138')` → `***` |
| 数字 / `bigint` | 先转成十进制文本再遮罩，如 `redactPhone(13800000000)` → `138****0000` |
| 布尔、对象、数组、symbol、函数 | 抛 `TypeError`，不静默放过（避免把无法脱敏的值当成安全值） |
| 非法策略（负数或小数位数、多字符 `maskChar`、空遮罩文案） | 抛 `RangeError` |

`full` 策略只判断是否为空串：非空值统一替换成 `mask`（默认 `***`）。空串仍返回空串。

### 记录级脱敏 `redactRecord(record, policyByFieldPath, ctx)`

- **不改入参**：返回全新的记录，嵌套对象与数组都是新引用；`Date` 按叶子复制。
- **字段路径**：`owner.phone` 逐层匹配；`items[].contact` 或 `items.*.contact` 匹配任意下标；
  `items.0.contact` 匹配指定下标；`**.contact` 匹配任意深度。空路径或含空层级的路径抛 `RangeError`。
- **未声明字段**：原样保留，本函数不按字段名猜测敏感度。
- **嵌套与数组**：逐层下钻，数组按下标逐项处理。
- **规则命中容器**：规则在**每个节点**上判定，不只是叶子。规则路径命中对象或数组时，对当前调用方
  不可见则整个容器替换成 `***` 且**不再递归**，可读性更好、也不会因递归暴露内部结构或数组长度；
  可见时返回深拷贝后的原样容器。这条规则同样算作「有明细不可见」，对应的汇总字段一并遮罩；
  因此 `{ contact: 规则 }` 作用于 `contact: { name, phone }` 时，无权限方拿到的是 `contact: '***'`
  而不是被拆开的 `contact.name` / `contact.phone`。
- **汇总字段**：规则里的 `summaryPaths` 声明由明细推导出来的汇总字段（金额汇总、合计等）。
  只要该规则的明细字段里有一个对当前调用方不可见，汇总字段就整体替换成 `***`，避免用合计
  反推被遮住的明细。汇总字段优先于明细字段匹配。
- **可见性**：`ctx.canSeePlaintext(fieldPath)` 返回 `true` 才给明文。**不提供该函数时一律按不可见
  处理**，即失败方向是脱敏而不是泄露。字段路径用 `.` 连接、数组下标写成数字，如 `items.0.contact`。
- **值类型**：命中的字符串按策略遮罩；数字与 `bigint` 在 `keep-ends` 策略下整体替换成 `***`
  （无法在保留部分位数的同时保证不泄露）；命中的 `null` / `undefined` 原样保留；命中的布尔等
  无法脱敏的类型抛 `TypeError`。命中 `full` 策略时任何非空值都替换成遮罩文案。
- **循环引用**：抛 `RangeError`，不静默截断。

### 日志脱敏 `redactForLog(value)`

- 递归复制入参，**不修改原对象**。
- 键名含 `password`、`token`、`secret`、`authorization`（不区分大小写）的值整体替换成 `***`。
- 其余键的值原样保留：字符串、数字、布尔、`null`、`undefined` 都按原值输出。
- 数组逐项处理，普通对象逐键处理，`Date` 复制一份。
- 其它对象（`Map`、`Set`、类实例等）替换成 `[未支持的对象：构造函数名]`，不猜测内部结构。
- 循环引用替换成 `[循环引用]`，不会死循环。

## 角色权限矩阵 `defineRoleMatrix`

```ts
const matrix = defineRoleMatrix({
  roles: ['角色甲', '角色乙'],
  resources: ['资源A'],
  cases: [
    { name: '甲可读', role: '角色甲', resource: '资源A', effect: 'allow' },
    { name: '乙不可读', role: '角色乙', resource: '资源A', effect: 'deny' },
  ],
});

describe(matrix.table, () => {
  it.each(matrix.rows)('$label', ({ effect }) => {
    // 按 effect 断言：allow 必须放行，deny 必须被拒。
  });
});
```

- 角色名、资源名全部由调用方以字符串传入，框架不认识任何具体角色。
- **每个资源都必须同时有 `allow` 与 `deny` 用例**；缺任一方直接抛 `RoleMatrixError`，测试随之失败。
- 同时校验：表格名（若显式给出）/角色/资源/用例非空、角色与资源不重复、用例名不重复、用例的角色与资源已声明。
- `table` 可省略，省略时按 `权限矩阵：<资源…> × <角色…>` 生成可读表名；`table` 可直接作为测试套件名。
- 校验失败时 `RoleMatrixError.problems` 一次列出全部问题，不只报第一条。
- `rows[].label` 形如 `[deny] 角色乙 → 资源A：乙不可读`，可直接作为用例名。

## 本地校验

```bash
pnpm --filter @mengine/shared lint
pnpm --filter @mengine/shared typecheck
pnpm --filter @mengine/shared test        # 含覆盖率，两个模块强制 100% 分支覆盖
```

覆盖率阈值写在 `vitest.config.ts`：`redact.ts` 与 `role-matrix.ts` 的语句、分支、函数、行
覆盖率都必须达到 100%，未达标时 `pnpm test` 以非零退出码结束。
