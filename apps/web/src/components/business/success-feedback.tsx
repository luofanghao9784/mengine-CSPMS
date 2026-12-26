import { Feedback, toast } from "@lanyun/ui"
import { useEffect } from "react"

/** 保存结果交给岚云通知区，不在列表上方插入占位。独立打开的页面也能使用同一宿主。 */
export function SuccessFeedback({ message }: { message: string }) {
  useEffect(() => {
    let active = true
    let id: number | undefined
    const announce = () => {
      if (!active || document.hidden || id !== undefined) return
      id = toast(message, { tone: "success" })
      document.removeEventListener("visibilitychange", announce)
    }
    // 页面在后台时等用户回来再通知。宿主挂载完成后只投递一次。
    if (document.hidden) document.addEventListener("visibilitychange", announce)
    else queueMicrotask(announce)
    return () => {
      active = false
      document.removeEventListener("visibilitychange", announce)
      if (id !== undefined) toast.dismiss(id)
    }
  }, [message])

  return <Feedback />
}
