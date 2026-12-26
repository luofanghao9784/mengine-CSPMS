import { useRef, type KeyboardEvent, type TouchEvent, type Touch } from "react"

/** 只响应预览区内的按键和单指横滑，纵向滚动和双指缩放留给浏览器。 */
export function usePhotoNavigation(index: number, count: number, select: (index: number) => void, loop = false) {
  const origin = useRef<Touch | null>(null)

  function move(target: number) {
    const next = loop ? (target + count) % count : Math.max(0, Math.min(target, count - 1))
    if (next !== index) select(next)
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (event.key === "ArrowLeft") move(index - 1)
    else if (event.key === "ArrowRight") move(index + 1)
    else if (event.key === "Home") move(0)
    else if (event.key === "End") move(count - 1)
    else return
    event.preventDefault()
  }

  function onTouchStart(event: TouchEvent<HTMLElement>) {
    origin.current = event.touches.length === 1 && event.target instanceof HTMLImageElement
      ? event.touches.item(0)
      : null
  }

  function onTouchEnd(event: TouchEvent<HTMLElement>) {
    const start = origin.current
    origin.current = null
    const end = event.changedTouches.item(0)
    if (!start || !end || start.identifier !== end.identifier || event.touches.length) return
    const dx = end.clientX - start.clientX
    const dy = end.clientY - start.clientY
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 2) move(index + (dx < 0 ? 1 : -1))
  }

  if (count < 2) return undefined
  return { onKeyDown, onTouchStart, onTouchEnd }
}
