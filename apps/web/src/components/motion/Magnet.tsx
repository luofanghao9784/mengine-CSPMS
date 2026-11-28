import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react"

import { createFrameLoop } from "./frame-loop"
import { durationMs, type MotionDuration } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export interface MagnetProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children: ReactNode
  /** 感知半径，单位 px；指针在这个范围内才会吸附 */
  padding?: number
  /** 最大位移，单位 px */
  maxOffset?: number
  /** 吸附强度，数值越大位移越小 */
  strength?: number
  disabled?: boolean
  /** 跟随的时长档位，默认 normal */
  duration?: MotionDuration
  className?: string
  innerClassName?: string
}

/**
 * 磁吸容器：指针靠近时内容朝指针方向轻微位移，离开后回位。
 *
 * - 只在指针进入感知范围或回位未停时跑 rAF，稳定后立刻停住；
 * - 减少动态效果时完全不挂指针监听，内容保持静止；
 * - 卸载时停掉帧循环、移除监听并把内层 transform 复位。
 */
const Magnet = ({
  children,
  padding = 80,
  maxOffset = 8,
  strength = 4,
  disabled = false,
  duration = "normal",
  className = "",
  innerClassName = "",
  style,
  ...rest
}: MagnetProps) => {
  const reduced = useReducedMotion()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const wrapper = wrapperRef.current
    const inner = innerRef.current
    if (!wrapper || !inner) return undefined

    const reached = Math.max(0, padding)
    const limit = Math.max(0, maxOffset)
    const divisor = Math.max(0.1, strength)
    const total = durationMs(duration)
    const current = { x: 0, y: 0 }
    let pointer: { x: number; y: number } | null = null

    const goal = () => {
      if (!pointer) return { x: 0, y: 0 }
      const rect = wrapper.getBoundingClientRect()
      const dx = pointer.x - (rect.left + rect.width / 2)
      const dy = pointer.y - (rect.top + rect.height / 2)
      const outside = Math.hypot(
        Math.max(0, Math.abs(dx) - rect.width / 2),
        Math.max(0, Math.abs(dy) - rect.height / 2),
      )
      if (outside > reached) return { x: 0, y: 0 }
      const pull = reached > 0 ? 1 - Math.min(1, outside / reached) : 1
      let x = (dx / divisor) * pull
      let y = (dy / divisor) * pull
      const length = Math.hypot(x, y)
      if (limit > 0 && length > limit) {
        x = (x / length) * limit
        y = (y / length) * limit
      }
      return { x, y }
    }

    const loop = createFrameLoop((delta) => {
      const target = goal()
      const progress = Math.min(1, delta / total)
      current.x += (target.x - current.x) * progress
      current.y += (target.y - current.y) * progress
      const moving = Math.abs(target.x - current.x) > 0.1 || Math.abs(target.y - current.y) > 0.1
      if (!moving) {
        current.x = target.x
        current.y = target.y
      }
      inner.style.transform =
        Math.abs(current.x) < 0.05 && Math.abs(current.y) < 0.05
          ? ""
          : `translate3d(${current.x.toFixed(2)}px, ${current.y.toFixed(2)}px, 0)`
      return moving
    })

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return
      pointer = { x: event.clientX, y: event.clientY }
      loop.wake()
    }

    const onPointerLeave = () => {
      pointer = null
      loop.wake()
    }

    if (!reduced && !disabled) {
      window.addEventListener("pointermove", onPointerMove, { passive: true })
      document.documentElement.addEventListener("pointerleave", onPointerLeave)
      window.addEventListener("blur", onPointerLeave)
    }

    return () => {
      loop.stop()
      window.removeEventListener("pointermove", onPointerMove)
      document.documentElement.removeEventListener("pointerleave", onPointerLeave)
      window.removeEventListener("blur", onPointerLeave)
      inner.style.transform = ""
    }
  }, [padding, maxOffset, strength, duration, reduced, disabled])

  return (
    <div ref={wrapperRef} className={className} style={{ display: "inline-block", ...style }} {...rest}>
      <div ref={innerRef} className={innerClassName} style={{ willChange: "transform" }}>
        {children}
      </div>
    </div>
  )
}

export default Magnet
