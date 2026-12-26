# 演示种子账号（F-21）

以下为 `pnpm db:seed`（需 `SEED_DEMO_ENABLED=1`）写入的假数据账号说明。**口令不进仓库**，见环境变量 `SEED_CREDENTIALS_FILE` 指向的 JSON 文件。

## 租户

| 名称 | 说明 |
| --- | --- |
| 测试-监理公司甲（演示） | 5 个项目（各一种状态）+ 3 家参建单位 |
| 测试-监理公司乙（演示） | 1 个进行中项目，用于跨租户拒绝 |

## 账号键一览

| 账号键 | 公司角色 | 项目岗位 / 外部身份 | 参与项目（编号） | 预期落点 |
| --- | --- | --- | --- | --- |
| `a_owner` | 主管理员 / `company_admin` | — | 甲公司全部（公司视图） | `/company/overview` |
| `a_user` | `company_user` | — | — | `/company/overview` |
| `a_readonly` | `company_readonly` | 进行中项目监理员 | `DEMO-A-01` | `/company/overview` |
| `a_special` | `company_special` | — | — | `/company/overview` |
| `a_chief` | `company_user` | 进行中总监；结束申请中专监 | `DEMO-A-01`、`DEMO-A-04` | `/company/overview` |
| `a_prof` | `company_user` | 进行中专业监理 | `DEMO-A-01` | `/company/overview` |
| `a_safety` | `company_user` | 进行中安全监理 | `DEMO-A-01` | `/company/overview` |
| `a_inspector` | `company_user` | 进行中监理员 | `DEMO-A-02` | `/company/overview` |
| `a_ext_authority` | 外部 / 主管部门 | 进行中外部 | `DEMO-A-01` | 进行中项目首页 |
| `a_ext_owner` | 外部 / 建设单位 | 两个进行中项目 | `DEMO-A-01`、`DEMO-A-02` | `/projects` |
| `a_ext_contractor` | 外部 / 施工单位 | 仅进行中 | `DEMO-A-01` | 进行中项目首页 |
| `b_owner` | 主管理员 / `company_admin` | — | 乙公司 | `/company/overview` |
| `b_chief` | `company_user` | 乙公司进行中总监 | `DEMO-B-01` | `/company/overview` |
| `platform_admin` | 无（纯平台号，不挂任何公司） | — | — | `/platform/home` |

`platform_admin` 的 `users.is_platform_admin = TRUE`，只用于进入 `/platform/*` 门闸演示；不会获得任何公司业务权限。

## 项目编号与目标状态（租户甲）

| 编号 | 状态 |
| --- | --- |
| `DEMO-A-01` | `in_progress` |
| `DEMO-A-02` | `in_progress` |
| `DEMO-A-03` | `in_progress` |
| `DEMO-A-04` | `closing` |
| `DEMO-A-05` | `closed` |

项目从进行中开始，后续状态均经 `transitionProjectStatus` 推进，事件表保留完整链。

## 使用

```bash
export SEED_DEMO_ENABLED=1
export SEED_CREDENTIALS_FILE=/绝对路径/演示凭据.json   # 须在仓库外
pnpm db:migrate
pnpm db:seed
```

轮换全部演示账号口令：

```bash
pnpm db:seed -- --rotate-passwords
```

标准输出仅含账号键与电话号，不含口令。