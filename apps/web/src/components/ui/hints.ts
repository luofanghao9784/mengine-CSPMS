import { MOTION_DURATION_MS } from "@/components/motion/tokens"

/** 提示挂到触发器所在的窗口，避免被表格、滚动区和独立浮窗裁切。 */
export function mountHints(owner: Document) {
  const win = owner.defaultView
  if (!win) return () => undefined
  const hint = owner.createElement("span")
  hint.className = "ly-tooltip cspms-hint"
  hint.id = "cspms-action-hint"
  hint.setAttribute("role", "tooltip")
  let anchor: HTMLElement | null = null
  let timer: number | undefined
  let warmUntil = 0

  function hide() {
    win?.clearTimeout(timer)
    if (hint.isConnected) {
      warmUntil = Date.now() + MOTION_DURATION_MS.slow
      hint.remove()
      const ids = anchor?.getAttribute("aria-describedby")?.split(/\s+/)
      if (anchor && ids?.includes(hint.id)) {
        const kept = ids.filter(id => id && id !== hint.id)
        if (kept.length) anchor.setAttribute("aria-describedby", kept.join(" "))
        else anchor.removeAttribute("aria-describedby")
      }
    }
    anchor = null
  }

  function show(event: PointerEvent | FocusEvent) {
    if ("pointerType" in event && event.pointerType === "touch") return
    const element = (event.target as Element).closest<HTMLElement>(
      '[data-hint], [data-slot="shell-sidebar-header"] button[aria-haspopup="dialog"], [data-slot="shell-user-menu"] button[aria-haspopup="menu"]',
    )
    if (element === anchor && (hint.isConnected || event.type !== "focusin")) return
    hide()
    if (!element || !win) return
    const keyboard = event.type === "focusin" && element.matches(":focus-visible")
    if (event.type === "focusin" && !keyboard) return
    anchor = element
    const reveal = () => {
      let text = element.dataset.hint
      if (!text) {
        // 项目与账号名称由岚云组件渲染，仅在栏宽不足时补全内容。
        if (element.getAttribute("aria-expanded") === "true") return
        const lines = Array.from(element.querySelectorAll("b, small"))
        if (!lines.some(line => line.scrollWidth > line.clientWidth)) return
        text = lines.map(line => line.textContent?.trim()).filter(Boolean).join("\n")
      }
      if (!text || !element.isConnected || element !== anchor) return
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      hint.classList.toggle("whitespace-pre-line", !element.dataset.hint)
      hint.textContent = text
      owner.body.append(hint)
      const width = hint.offsetWidth
      const height = hint.offsetHeight
      const left = rect.left + (rect.width - width) / 2
      const above = rect.top - height - 8
      const top = above >= 8 ? above : rect.bottom + 8
      hint.style.left = `${Math.max(8, Math.min(left, win.innerWidth - width - 8))}px`
      hint.style.top = `${Math.max(8, Math.min(top, win.innerHeight - height - 8))}px`
      if (text !== element.getAttribute("aria-label") && text !== element.textContent?.trim()) {
        const ids = element.getAttribute("aria-describedby")
        element.setAttribute("aria-describedby", ids ? `${ids} ${hint.id}` : hint.id)
      }
    }
    // 首次悬停稍等，连续查看相邻操作或键盘聚焦时立即给出说明。
    if (keyboard || Date.now() < warmUntil) reveal()
    else timer = win.setTimeout(reveal, MOTION_DURATION_MS.slow)
  }

  function leave(event: MouseEvent) {
    const next = event.relatedTarget
    if (anchor && (!next || !("nodeType" in next) || !anchor.contains(next as Node))) hide()
  }
  function key(event: KeyboardEvent) {
    if (event.key === "Escape") hide()
  }
  owner.addEventListener("pointerover", show)
  owner.addEventListener("pointerout", leave)
  owner.addEventListener("focusin", show)
  owner.addEventListener("focusout", hide)
  owner.addEventListener("pointerdown", hide, true)
  owner.addEventListener("scroll", hide, true)
  owner.addEventListener("keydown", key)
  win.addEventListener("resize", hide)
  win.addEventListener("blur", hide)
  return () => {
    hide()
    owner.removeEventListener("pointerover", show)
    owner.removeEventListener("pointerout", leave)
    owner.removeEventListener("focusin", show)
    owner.removeEventListener("focusout", hide)
    owner.removeEventListener("pointerdown", hide, true)
    owner.removeEventListener("scroll", hide, true)
    owner.removeEventListener("keydown", key)
    win.removeEventListener("resize", hide)
    win.removeEventListener("blur", hide)
  }
}
