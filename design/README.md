# 设计稿参考（只读）

`c-demo/` 是老板定稿的前端风格 demo（C 版：工地橙 + 石板灰，可折叠侧栏，多动效），**仅作视觉与交互参考**：

- 不参与 workspace、lint、typecheck、build 和 CI（根配置需显式排除 `design/`）。
- 数据全部是编造的演示数据。
- 正式代码在 `apps/web`，按任务逐步从这里迁移并重构，不要整体拷贝。
- 看效果：`cd design/c-demo && npm install && npm run dev`，打开 `http://localhost:5173/#/C/login`；`?collapsed=1` 折叠侧栏，`?cmdk=1` 打开命令面板。
