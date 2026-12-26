import { LoginPage } from "@/components/auth/login-page"

/**
 * 登录页示例（F-10），作为 `/components` 开发示例页里的一个区块。
 *
 * 与 F-07 的动效区块一样挂在同一套机制下，只在 dev 下随示例页动态载入，
 * 生产构建不含本区块。页面里的文案与提示都是编造的，没有预填账号。
 */
export function LoginGallerySection() {
  return (
    <section id="login" className="rounded-xl bg-card p-6 ring-1 ring-foreground/10">
      <h2 className="ly-headline font-semibold text-foreground">登录页（F-10）</h2>
      <p className="mt-1 ly-footnote text-muted-foreground">
        点阵背景 + 逐字标题 + 扫光标签 + 磁吸按钮；不发请求、不预填账号、不存密码。
        提交回调只在本页打一行日志，便于观察校验与加载态。
      </p>
      <div className="mt-5 overflow-hidden rounded-xl ring-1 ring-foreground/10">
        <LoginPage
          className="min-h-[680px]"
          onSubmit={(payload) => {
            console.info("[演示] 登录页提交（仅打日志，不发请求）", {
              phone: payload.phone,
              remember: payload.remember,
            })
          }}
        />
      </div>
    </section>
  )
}

export default LoginGallerySection
