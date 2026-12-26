import { useId, useLayoutEffect, useRef } from "react"
import { Alert } from "@lanyun/ui"
import styles from "./workbench.module.css"

// 使用浮窗所在文档的原生模态层，独立窗口也能正确限制焦点和处理 Esc。
export function ConfirmAction({ title, description, action, onCancel, onConfirm }: {
  title: string
  description: string
  action: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} className={styles.confirm} aria-labelledby={id} aria-describedby={id + "-description"}
      onCancel={(event) => { event.preventDefault(); onCancel() }}>
      <Alert
        open inline embedded
        title={<h2 id={id}>{title}</h2>}
        message={<span id={id + "-description"}>{description}</span>}
        actions={[
          { label: action, role: "destructive", onClick: onConfirm },
          { label: "取消", role: "cancel", onClick: onCancel },
        ]}
      />
    </dialog>
  )
}
