import { ArrowLeft } from "lucide-react"

import { Button } from "@/components/ui/button"
import { navigateTo } from "@/components/shell/shell-state"

interface ErrorPageProps {
  code: 403 | 404
  title: string
  description: string
  backLabel?: string
  backPath?: string
}

/** 403 / 404 页：带可聚焦的返回按钮。 */
export function ErrorPage({
  code,
  title,
  description,
  backLabel = "返回",
  backPath,
}: ErrorPageProps) {
  const handleBack = () => {
    if (backPath) {
      navigateTo(backPath)
      return
    }
    window.history.back()
  }

  return (
    <div
      data-slot="error-page"
      data-code={code}
      className="mx-auto flex max-w-md flex-col items-center px-6 py-20 text-center"
    >
      <p className="font-mono text-4xl font-semibold tabular-nums text-muted-foreground">{code}</p>
      <h2 className="mt-4 text-lg font-semibold text-foreground">{title}</h2>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
      <Button type="button" variant="outline" size="sm" className="mt-6" onClick={handleBack}>
        <ArrowLeft aria-hidden="true" className="size-4" />
        {backLabel}
      </Button>
    </div>
  )
}

export function ForbiddenPage({ backPath }: { backPath?: string }) {
  return (
    <ErrorPage
      code={403}
      title="没有访问权限"
      description="当前账号无法打开此页面。如需访问，请联系公司管理员（演示说明）。"
      backPath={backPath}
    />
  )
}

export function NotFoundPage() {
  return (
    <ErrorPage
      code={404}
      title="页面不存在"
      description="地址可能有误，或该功能尚未开放。请检查链接后重试（演示）。"
      backLabel="返回上一页"
    />
  )
}