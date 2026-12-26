import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { useSession } from "@/lib/session/session-provider"

const groups = [
  { name: "平台", roles: { platform_admin: "平台管理员" } },
  {
    name: "澄江监理 · 业务演示",
    roles: { admin: "公司管理员", chief: "项目总监", prof: "专业监理工程师", ro: "只读人员" },
  },
  {
    name: "模拟甲公司 · 公司管理",
    roles: { a_owner: "公司管理员", a_user: "普通用户", a_readonly: "只读用户", a_special: "特殊权限用户" },
  },
  {
    name: "模拟甲公司 · 项目监理",
    roles: { a_chief: "项目总监", a_prof: "专业监理工程师", a_safety: "安全监理", a_inspector: "监理员" },
  },
  {
    name: "模拟甲公司 · 外部协作",
    roles: { a_ext_authority: "主管部门", a_ext_owner: "建设单位", a_ext_contractor: "施工单位" },
  },
  { name: "模拟乙公司", roles: { b_owner: "公司管理员", b_chief: "项目总监" } },
]

interface Props {
  busy: boolean
  setPending: (pending: boolean) => void
}

export default function LocalDemoLogin({ busy, setPending }: Props) {
  const { applyIssuedToken } = useSession()
  const [available, setAvailable] = useState<string[]>([])
  const [selected, setSelected] = useState("")
  const [error, setError] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    fetch("/__local-demo/roles", { method: "POST", signal: controller.signal })
      .then(async (response) => {
        if (response.ok) setAvailable(await response.json())
        else if (response.status === 503) setError("本机模拟账号读取失败，请检查演示数据。")
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("无法连接本机演示服务。")
      })
    return () => controller.abort()
  }, [])

  async function login(key: string) {
    if (busy) return
    setPending(true)
    setSelected(key)
    setError("")
    try {
      const response = await fetch("/__local-demo/" + key, { method: "POST" })
      if (!response.ok) {
        setError(response.status === 429 ? "登录过于频繁，请稍后再试。" : "该角色登录失败，请检查本机账号和服务。")
        return
      }
      const { token } = await response.json()
      if (typeof token !== "string" || !token || (await applyIssuedToken(token))) {
        setError("获取角色权限失败，请重新登录。")
      }
    } catch {
      setError("本机演示服务连接失败，请稍后再试。")
    } finally {
      setSelected("")
      setPending(false)
    }
  }

  if (!available.length && !error) return null
  return (
    <section aria-label="模拟账号一键登录" className="mt-6 rounded-4xl bg-card p-5 text-left text-card-foreground shadow-xl">
      <div className="flex items-center justify-between">
        <h2 className="ly-title font-semibold">模拟账号一键登录</h2>
        <span className="ly-footnote text-muted-foreground">仅本地开发</span>
      </div>
      {error && <p role="alert" className="mt-2 ly-body text-destructive">{error}</p>}
      {groups.map(({ name, roles }) => {
        const entries = Object.entries(roles).filter(([key]) => available.includes(key))
        if (!entries.length) return null
        return (
          <fieldset key={name} className="mt-3 min-w-0">
            <legend className="mb-1 ly-footnote font-medium text-muted-foreground">{name}</legend>
            <div className="flex flex-wrap gap-1">
              {entries.map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  loading={selected === key}
                  onClick={() => void login(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </fieldset>
        )
      })}
    </section>
  )
}
