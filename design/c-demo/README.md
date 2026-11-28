# 监理管理系统 · 前端风格 demo（第二轮，仅本地，不进仓库）
- 启动：`cd /workspace/jianli-demo && npm install && npm run dev`，打开 http://localhost:5173/
- 路由：`#/A/login`、`#/B/home`、`#/C/projects`、`#/A/records?dialog=1`、`?state=empty`、`?state=loading`
- 截图：先起 dev 服务，再 `node scripts/shoot.mjs A B C && python3 scripts/montage.py`
- 色阶：`node scripts/gen-colors.mjs`（UI Colors 式 50–950，600 档 = 主色）
- 共用：src/shared.tsx（状态标签、分页、空状态、骨架、分组表单弹窗）；各版在 src/themes/{A,B,C}.tsx

## 第三轮（C 版侧边栏 + 动效）
- C 版额外参数：`#/C/home?collapsed=1`（侧栏折叠）、`#/C/home?cmdk=1`（打开命令面板）；按 ⌘K / Ctrl+K 唤起，Esc 关闭。
- 截图：`node scripts/shoot.mjs C`；总览：`python3 scripts/montage.py C`；录屏：`node scripts/record.mjs`（需先 `npm run dev`）。
