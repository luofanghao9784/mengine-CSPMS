/**
 * F-86：平台业务页占位。标题与立达菜单文案 1:1；真实表格/接口在 F-87～F-92。
 * 视觉沿用公司级卡片与字号，不抄立达横向顶栏皮肤。
 */
export function PlatformPlaceholderPage({ title }: { title: string }) {
  return (
    <div className="mx-auto w-full max-w-4xl px-6 py-8" data-slot="platform-placeholder">
      <h2 className="text-xl leading-7 font-semibold text-foreground">{title}</h2>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">
        待后续任务接入。本页仅作平台级入口占位，已受平台管理员门闸保护；不提供假业务数据，也不链到公司业务页。
      </p>
      <section className="mt-6 rounded-xl border border-border bg-card p-5">
        <p className="text-sm leading-6 text-muted-foreground">
          功能字段、筛选、按钮与状态流转将按立达平台级 1:1 实现；界面风格保持 mengine-CSPMS 公司级。
        </p>
      </section>
    </div>
  )
}
