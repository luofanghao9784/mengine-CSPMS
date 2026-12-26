# 岚云 UI v1.7.1 第五阶段视觉与偏差验收

平台账户分布及价格统计使用 DonutChart、Progress 和 Stat。公司总览和项目首页用 Panel 组织内容，保留原有筛选联动、趋势和操作入口。公司项目详情、平台审核详情使用 KeyValue。小梦保留移动、独立窗口和原有输入行为，修正深色模式下当前项目栏的背景透色。

## 复核口径

在 apps/web 执行 `pnpm exec lanyun-ui-check src --strict --max 2000`，共扫描 288 个文件。原 38 项警告、17 项提示中，47 项做了实现调整，8 项使用规范允许的逐行例外。严格扫描为 0 错误、0 警告、0 提示。在临时副本去除全部例外标记复扫，得到 5 项警告、3 项提示，与下表的例外逐项吻合。扫描器及其规则未修改。

侧栏、菜单、账号中心、标签、筛选条件和批量栏涉及组件内部结构。沿用仓库的岚云 1.7.1 本地补丁，为组件补充响应式布局。原有 21 处业务样式覆盖已移除，部分布局规则由组件包维护。不是未经修改的上游包。后续升级须复核补丁、窄屏和键盘交互。

## 验收表

|范围|验证内容|结果|
|---|---|---|
|静态与构建|严格扫描、零警告 lint、类型检查、生产构建、开发入口排除|通过。Vite 仍有大于 500 kB 的分包提醒|
|自动化回归|117 个测试文件，含审批、天气、表单、动效和权限|1277 项通过。骨架定位改为原生组件，列数与宽度断言保留|
|页面|36 个业务路由及登录、小梦，明暗主题各 38 个视图。业务路由另查桌面与 390 像素宽度|76 个视图和 144 组宽度检查通过，无页面横向溢出、脚本或接口错误|
|详情及反馈|深色 13 个详情和审核场景，浅色归档预览，分别检查 1440、1280、390 像素布局及关闭焦点|通过。公司项目行点击详情另测三个宽度|
|统计|账户四类之和、图例裁切、客户排行到价格明细、四张价格卡片|三个宽度均通过|
|小梦|条形图示例按最大值归一化，模型配置保存、移除取消、移除确认|四项分别为 50%、80%、60%、100%。配置使用本地假值，未请求模型|
|外壳与列表|侧栏收起、项目切换、标签切换、手机账号中心、搜索、选择、批量清空、分页|通过。未执行批量删除|
|有权限|模拟公司管理员进入公司用户管理并选择成员|菜单可见、列表可查、详情可打开|
|无权限|模拟项目总监直接访问公司成员管理|菜单不可见，接口返回 403，页面拒绝访问|

逐项表记录源码和规则复核，浏览器覆盖以上场景。没有逐条做像素比对，也没有对每个例外单独执行真实业务写入。未修改服务端权限、数据库或部署环境。

## 原始位置与处理

位置相对 apps/web/src，行号为修改前的扫描行号。

|序号|级别|原位置|处理内容|结论|
|---|---|---|---|---|
|1|警告|`lanyun.css:198`|组合侧栏品牌区去除双重内边距，检查项目切换入口|已调整|
|2|警告|`lanyun.css:199`|底部操作区由业务容器纵向排列，检查账号入口|已调整|
|3|警告|`lanyun.css:201`|抽屉弹层层级由岚云侧栏的抽屉模式管理|已调整|
|4|警告|`lanyun.css:202`|抽屉内弹层宽度不超过容器|已调整|
|5|警告|`lanyun.css:203`|账号及项目切换菜单保留屏幕边距|已调整|
|6|警告|`lanyun.css:204`|切换菜单限制高度，保留关闭入口|已调整|
|7|警告|`lanyun.css:206`|窄屏账号中心改为单列|已调整|
|8|警告|`lanyun.css:207`|账号中心窄屏导航分为两列|已调整|
|9|警告|`lanyun.css:208`|窄屏隐藏重复身份卡|已调整|
|10|警告|`lanyun.css:210`|折叠侧栏隐藏重复文字，保留提示|已调整|
|11|警告|`lanyun.css:211`|折叠菜单图标居中|已调整|
|12|警告|`lanyun.css:230`|标签关闭按钮在键盘聚焦时可见|已调整|
|13|警告|`lanyun.css:232`|手机仅显示当前标签|已调整|
|14|警告|`lanyun.css:233`|手机当前标签可收缩|已调整|
|15|警告|`lanyun.css:234`|手机固定标签显示名称|已调整|
|16|警告|`lanyun.css:264`|窄屏筛选区不显示重复分隔线|已调整|
|17|警告|`lanyun.css:579`|恢复组件内置筛选条件间距和换行|已调整|
|18|警告|`lanyun.css:580`|筛选条件宽度受容器限制|已调整|
|19|警告|`lanyun.css:581`|长筛选值省略显示|已调整|
|20|警告|`lanyun.css:582`|清除按钮不随文字压缩|已调整|
|21|警告|`lanyun.css:598`|批量栏按内容换行，核对全选和取消|已调整|
|22|警告|`components/company/overview-project-card.tsx:166`|圆环周长保留原始数值|已调整|
|23|警告|`components/company/overview-project-card.tsx:167`|圆环偏移保留原始数值|已调整|
|24|警告|`components/motion/Magnet.tsx:92`|磁吸位移直接使用坐标值|已调整|
|25|警告|`components/project-home/project-home-page.tsx:165`|工程进度提交值保留两位小数|保留并注明例外|
|26|警告|`components/project-home/weather-dialog.tsx:121`|天气纬度发送前降低精度|保留并注明例外|
|27|警告|`components/project-home/weather-dialog.tsx:122`|天气经度发送前降低精度|保留并注明例外|
|28|警告|`components/archive/archive-page.tsx:377`|目录按层级递归缩进，检查展开及预览|已调整|
|29|警告|`components/platform/platform-user-stats-page.tsx:89`|DonutChart 显示账户占比，合计与分项核对|已调整|
|30|警告|`components/platform/platform-user-stats-page.tsx:108`|原生图例统一配色，检查窄屏名称|已调整|
|31|警告|`components/shell/app-shell.tsx:180`|按折叠菜单实时坐标定位提示|保留并注明例外|
|32|警告|`components/xiaomeng/workbench-avatar.module.css:78`|头像细节使用控件阴影令牌|已调整|
|33|警告|`components/xiaomeng/workbench-avatar.module.css:166`|头像局部浮层改用控件阴影令牌|已调整|
|34|警告|`components/xiaomeng/workbench-avatar.module.css:292`|头像装饰改用控件阴影令牌|已调整|
|35|警告|`components/company/company-projects-page.tsx:589`|电子章和两级知识库共用预览地址释放逻辑，保留 60 秒|已调整|
|36|警告|`components/xiaomeng/workbench.tsx:147`|主窗口使用 toast，独立窗口的通知在本窗口显示|已调整|
|37|警告|`components/archive/archive-preview.tsx:120`|制表符文档保留原始表格语义|保留并注明例外|
|38|警告|`components/xiaomeng/workbench.module.css:246`|输入区按可读行宽收缩，检查明暗主题|已调整|
|39|提示|`components/archive/archive-preview.tsx:137`|预览拖动期间通过状态属性隔离内嵌文档鼠标事件|已调整|
|40|提示|`components/auth/login-page.tsx:418`|登录箭头使用公共动效，响应减少动态效果偏好|已调整|
|41|提示|`components/business/skeletons.tsx:34`|表格骨架使用 Skeleton，保留宽度和列数断言|已调整|
|42|提示|`components/company/company-overview-page.tsx:317`|光晕延迟移至样式表|已调整|
|43|提示|`components/company/company-overview-page.tsx:506`|查询箭头与登录共用动效|已调整|
|44|提示|`components/company/overview-project-card.tsx:244`|公司记录天数比例改用 Progress|已调整|
|45|提示|`components/daily-records/rich-field.tsx:54`|富文本样式使用类名，保留下划线和删除线组合|已调整|
|46|提示|`components/motion/PageTransition.tsx:23`|路由入场保留统一动效令牌与调用方样式|已调整|
|47|提示|`components/platform/platform-user-stats-page.tsx:180`|用户排行使用 Progress，最高值为满格|已调整|
|48|提示|`components/platform/platform-user-stats-page.tsx:242`|客户排行使用 Progress，验证跳转明细|已调整|
|49|提示|`components/xiaomeng/openui.tsx:77`|OpenUI 使用 Progress，核对四项图值|已调整|
|50|提示|`components/xiaomeng/workbench-launcher.tsx:157`|浮窗启动按钮按展开状态控制可见性|已调整|
|51|提示|`components/xiaomeng/workbench-window.tsx:233`|移除无引用的操作区宽度变量|已调整|
|52|提示|`dev/motion-gallery-section.tsx:108`|演示按钮统一为固定尺寸类|已调整|
|53|提示|`components/auth/forced-password-change-page.tsx:150`|独立改密流程保留一级标题|保留并注明例外|
|54|提示|`components/shell/app-shell.tsx:378`|当前路由保留读屏专用标题|保留并注明例外|
|55|提示|`dev/components-gallery.tsx:132`|开发示例页保留独立标题，检查生产构建不含入口|保留并注明例外|
