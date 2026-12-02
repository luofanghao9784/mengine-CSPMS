/**
 * F-86 平台首页：最小可进门。
 *
 * 本 PR 只开壳与门闸，不造假统计；F-87 的看板、F-88～F-92 的业务页后续单独接入。
 * 视觉沿用公司级同一套 AppShell / 设计 token / 品牌区。
 */
export function PlatformHomePage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-6 py-8" data-slot="platform-home">
      <h2 className="text-xl leading-7 font-semibold text-foreground">平台首页</h2>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        当前为平台级最小入口（演示）：路由壳、导航与权限门闸已启用，业务模块随 F-87～F-92 逐步开放。
      </p>

      <section
        className="mt-6 rounded-xl border border-border bg-card p-5"
        aria-labelledby="platform-open-title"
      >
        <h3 id="platform-open-title" className="text-sm leading-6 font-semibold text-foreground">
          本阶段可用
        </h3>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          平台管理员可进入本页；公司管理员、普通用户、外部账号与只读用户访问 `/platform/*` 均为 403，
          平台账号也不会因此获得任何公司业务权限。
        </p>
      </section>

      <section
        className="mt-4 rounded-xl border border-border bg-card p-5"
        aria-labelledby="platform-next-title"
      >
        <h3 id="platform-next-title" className="text-sm leading-6 font-semibold text-foreground">
          后续模块
        </h3>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          首页统计、监理公司管理、项目审批、平台账号、全系统用户与平台知识库将在后续任务实现；
          当前不提供假数据或指向公司业务页的占位链接。
        </p>
      </section>
    </div>
  )
}