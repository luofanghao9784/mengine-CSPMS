import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react"

import { createFrameLoop } from "./frame-loop"
import { durationMs } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export interface SpotlightCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children: ReactNode
  /** 聚光颜色，任意 CSS 颜色值 */
  spotlightColor?: string
  /** 聚光半径，单位 px */
  spotlightSize?: number
  /** 聚光透明度，0 到 1 */
  intensity?: number
  disabled?: boolean
}

/**
 * 聚光卡片：指针在卡片上移动时，卡片内一块径向光斑跟随指针。
 *
 * - 用 CSS 自定义属性驱动 `background`，每帧只写一处样式；
 * - 指针离开后光斑淡出并停止 rAF，静止时不重绘；
 * - 减少动态效果时不跟随指针，也不挂监听。
 */
const SpotlightCard = ({
  children,
  spotlightColor = "color-mix(in srgb, var(--ly-on-dark) 60%, transparent)",
  spotlightSize = 240,
  intensity = 0.15,
  disabled = false,
  className = "",
  style,
  ...rest
}: SpotlightCardProps) => {
  const reduced = useReducedMotion()
  const rootRef = useRef<HTMLDivElement>(null)
  const lightRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const root = rootRef.current
    const light = lightRef.current
    if (!root || !light) return undefined

    const size = Math.max(40, spotlightSize)
    const alpha = Math.min(1, Math.max(0, intensity))
    const current = { x: 0, y: 0, presence: 0 }
    const goal = { x: 0, y: 0, presence: 0 }
    const total = durationMs("normal")
    let painted = ""

    const paint = () => {
      const background = `radial-gradient(circle ${size}px at ${current.x.toFixed(1)}px ${current.y.toFixed(
        1,
      )}px, ${spotlightColor}, transparent 70%)`
      if (background !== painted) {
        painted = background
        light.style.background = background
      }
      light.style.opacity = current.presence.toFixed(3)
    }

    const loop = createFrameLoop((delta) => {
      const progress = Math.min(1, delta / total)
      current.x += (goal.x - current.x) * progress
      current.y += (goal.y - current.y) * progress
      current.presence += (goal.presence - current.presence) * progress
      const moving =
        Math.abs(goal.x - current.x) > 0.2 ||
        Math.abs(goal.y - current.y) > 0.2 ||
        Math.abs(goal.presence - current.presence) > 0.004
      if (!moving) {
        current.x = goal.x
        current.y = goal.y
        current.presence = goal.presence
      }
      paint()
      return moving
    })

    const onPointerMove = (event: PointerEvent) => {
      const rect = root.getBoundingClientRect()
      goal.x = event.clientX - rect.left
      goal.y = event.clientY - rect.top
      goal.presence = alpha
      loop.wake()
    }

    const onPointerLeave = () => {
      goal.presence = 0
      loop.wake()
    }

    if (!reduced && !disabled) {
      root.addEventListener("pointermove", onPointerMove, { passive: true })
      root.addEventListener("pointerleave", onPointerLeave)
    }

    return () => {
      loop.stop()
      root.removeEventListener("pointermove", onPointerMove)
      root.removeEventListener("pointerleave", onPointerLeave)
      light.style.opacity = "0"
    }
  }, [spotlightColor, spotlightSize, intensity, reduced, disabled])

  return (
    <div
      ref={rootRef}
      className={`relative isolate overflow-hidden ${className}`.trim()}
      style={style}
      {...rest}
    >
      <span
        ref={lightRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 opacity-0"
      />
      {children}
    </div>
  )
}

export default SpotlightCard
