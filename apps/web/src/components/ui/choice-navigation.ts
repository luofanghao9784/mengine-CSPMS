import type { KeyboardEvent } from "react"

/** 方向键只移动焦点。回车、空格和点击仍交给原按钮，避免浏览时切换筛选或提交。 */
export function moveChoiceFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing ||
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  const key = event.key
  if (!key.startsWith("Arrow") && key !== "Home" && key !== "End") return
  const target = event.target
  if (!(target instanceof HTMLButtonElement)) return

  const folder = target.hasAttribute("data-folder-choice")
  const group = target.closest(folder ? "aside, .folder-choices" : ".ly-seg, .record-categories")
  if (!group) return
  const vertical = folder || group.getAttribute("aria-orientation") === "vertical"
  const previous = vertical ? "ArrowUp" : "ArrowLeft"
  const next = vertical ? "ArrowDown" : "ArrowRight"
  if (key !== previous && key !== next && key !== "Home" && key !== "End") return

  const choices = Array.from(group.querySelectorAll<HTMLButtonElement>(
    folder ? "button[data-folder-choice]:enabled" : ":scope > button:enabled",
  )).filter(item => !item.closest('[hidden], [inert], [aria-disabled="true"]'))
  const index = choices.indexOf(target)
  if (index < 0) return
  let destination = index
  if (key === "Home") destination = 0
  if (key === "End") destination = choices.length - 1
  if (key === previous) destination--
  if (key === next) destination++
  event.preventDefault()
  choices[destination]?.focus()
}
