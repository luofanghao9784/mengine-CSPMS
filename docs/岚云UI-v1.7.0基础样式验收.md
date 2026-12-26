# 岚云 UI v1.7.0 基础样式验收

2026-12-17，本地开发环境，使用模拟账号。未部署。范围为登录、平台、公司、项目、小梦的基础样式及主题，业务流程未变更。

## 版本和复现

[岚云 UI 源码 f3126a3](https://github.com/dimmm1125-coder/lanyun-ui/tree/f3126a3a220199fb729d11b633a0a697d817cd6c) 的类型入口指向 TSX 源码，会触发本项目的严格数组访问和未使用导入检查。项目内的安装包保留上游 dist 的 JS 和 CSS，增加生成的声明，并将 package.json 中 types 和 exports["."].types 指向 ./dist/types/index.d.ts。未降低项目的 TypeScript 检查标准。

重新打包时，在对应上游源码目录安装依赖后，用 TypeScript 7.0.2 执行以下命令生成声明，调整上述两个入口，再执行 npm pack --ignore-scripts。将 tgz 放入 apps/web/vendor 后更新 pnpm 锁文件。

```sh
tsc --ignoreConfig --strict --skipLibCheck --module ESNext --moduleResolution bundler --target ES2022 --jsx react-jsx --declaration --emitDeclarationOnly --outDir dist/types src/index.ts
```

## 验收表

| 检查项 | 结果 |
|---|---|
| 安装包 | 已安装 1.7.0，SHA-512 与锁文件一致 |
| 颜色 | 主题测试读取组件库令牌及项目映射，23 项通过，含主按钮、六种状态及深浅色对比度 |
| 字体 | 正文 13px，中文无衬线字体栈，页面文本按 11、12、13、15、17、22、28px 七档检查 |
| 间距、圆角 | 官方扫描未检出档外间距和圆角。新增每日记录弹窗实测圆角 26px，内边距 20px / 24px，主按钮胶囊圆角 |
| 主题切换 | 点击切换深色、浅色，分别刷新并重新打开添加记录弹窗，主题保持一致 |
| 响应式 | 每日记录在 1280px 将日期筛选移到第二行，390px 将分组和添加按钮放在同一行 |
| 有权限 | 公司管理员可见公司成员入口，点击进入列表 |
| 无权限 | 项目总监看不到公司成员入口，直达地址显示 403 无权限页 |
| 前端检查 | 117 个测试文件共 1275 项通过，lint、类型检查、生产构建通过。构建保留大于 500 kB 的包体提示 |
| 扫描 | 在 apps/web 运行 pnpm exec lanyun-ui-check src --strict。286 个文件，错误 101 → 0，警告 825 → 102，提示 115 → 23 |

剩余警告包括 59 处组件样式覆盖、13 处格式化、12 处原生控件、10 处阴影、6 处行内布局、1 处页面外壳和 1 处打印字体。打印保留宋体。小梦形象中的装饰阴影与业务控件样式需分开看待。未添加扫描忽略标记。

## 浏览器逐页核对

用 Chrome 打开页面，检查可见文本字号、页面内容、主体横向溢出和运行错误。桌面采用浅色 1440px 和深色 1280px，36 个业务页面另在两种主题下切换到 390px 检查主体宽度。登录页和小梦单独检查桌面显示。此表不代表逐个操作全部业务按钮和弹窗。

| 范围 | 页面或入口 | 浅色 | 深色 | 390px 主体宽度 |
|---|---|---|---|---|
| 公司 | /company/authority | 通过 | 通过 | 通过 |
| 公司 | /company/contractor | 通过 | 通过 | 通过 |
| 公司 | /company/knowledge | 通过 | 通过 | 通过 |
| 公司 | /company/members | 通过 | 通过 | 通过 |
| 公司 | /company/overview | 通过 | 通过 | 通过 |
| 公司 | /company/owner | 通过 | 通过 | 通过 |
| 公司 | /company/parties | 通过 | 通过 | 通过 |
| 公司 | /company/projects | 通过 | 通过 | 通过 |
| 公司 | /company/workers | 通过 | 通过 | 通过 |
| 平台 | /platform/approvals/new-project | 通过 | 通过 | 通过 |
| 平台 | /platform/approvals/price-negotiation | 通过 | 通过 | 通过 |
| 平台 | /platform/approvals/project-close | 通过 | 通过 | 通过 |
| 平台 | /platform/authority/city | 通过 | 通过 | 通过 |
| 平台 | /platform/authority/district | 通过 | 通过 | 通过 |
| 平台 | /platform/authority/province | 通过 | 通过 | 通过 |
| 平台 | /platform/build/accounts | 通过 | 通过 | 通过 |
| 平台 | /platform/company/accounts | 通过 | 通过 | 通过 |
| 平台 | /platform/construction/accounts | 通过 | 通过 | 通过 |
| 平台 | /platform/home/prices | 通过 | 通过 | 通过 |
| 平台 | /platform/home/users | 通过 | 通过 | 通过 |
| 平台 | /platform/knowledge | 通过 | 通过 | 通过 |
| 平台 | /platform/projects | 通过 | 通过 | 通过 |
| 平台 | /platform/users | 通过 | 通过 | 通过 |
| 公司 | /projects | 通过 | 通过 | 通过 |
| 项目 | approvals | 通过 | 通过 | 通过 |
| 项目 | archive | 通过 | 通过 | 通过 |
| 项目 | events | 通过 | 通过 | 通过 |
| 项目 | hazards | 通过 | 通过 | 通过 |
| 项目 | home | 通过 | 通过 | 通过 |
| 项目 | ledger | 通过 | 通过 | 通过 |
| 登录 | login | 通过 | 通过 | 未单测 |
| 项目 | records | 通过 | 通过 | 通过 |
| 项目 | records/monthly | 通过 | 通过 | 通过 |
| 项目 | records/weekly | 通过 | 通过 | 通过 |
| 项目 | search | 通过 | 通过 | 通过 |
| 项目 | standards | 通过 | 通过 | 通过 |
| 项目 | upload | 通过 | 通过 | 通过 |
| 小梦 | xm | 通过 | 通过 | 未单测 |
