import { useEffect, useRef, type CSSProperties } from "react"

import { createFrameLoop } from "./frame-loop"
import { MOTION_FOLLOW_MS } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export interface DotGridProps {
  /** 圆点直径，单位 px */
  dotSize?: number
  /** 圆点之间的空隙，单位 px */
  gap?: number
  baseColor?: string
  activeColor?: string
  /** 指针影响半径，单位 px */
  proximity?: number
  /** 指针靠近时的位移强度，0 到 1 之间更柔和 */
  strength?: number
  className?: string
  style?: CSSProperties
}

interface Dot {
  x: number
  y: number
}

interface Rgb {
  r: number
  g: number
  b: number
}

const FALLBACK_COLOR: Rgb = { r: 255, g: 255, b: 255 }

function parseHexColor(input: string): Rgb {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim())
  const digits = match?.[1]
  if (!digits) return FALLBACK_COLOR
  const hex = digits.length === 3 ? digits.replace(/./g, (digit) => digit + digit) : digits
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  }
}

const toCssColor = (color: Rgb): string => `rgb(${color.r}, ${color.g}, ${color.b})`

const mixColor = (from: Rgb, to: Rgb, amount: number): Rgb => {
  const channel = (a: number, b: number) => Math.round(a + (b - a) * amount)
  return { r: channel(from.r, to.r), g: channel(from.g, to.g), b: channel(from.b, to.b) }
}

/**
 * 点阵背景：指针靠近时圆点被推开并点亮，离开后回位。
 *
 * - 只在有位移（指针在场或回弹未停）时跑 rAF，静止后完全停住，不常驻重绘；
 * - 页面不可见（`visibilitychange`）或画布滚出视口时立即取消 rAF；
 * - 系统开启「减少动态效果」时只静态绘制一次，不挂指针监听、不跑 rAF；
 * - 元素尺寸为 0（例如所在层 display:none）时不建网格、不绘制，恢复尺寸后由 ResizeObserver 补绘；
 * - 卸载时取消 rAF、断开两个 Observer、移除全部监听。
 */
const DotGrid = ({
  dotSize = 4,
  gap = 20,
  baseColor = "var(--ly-navy)",
  activeColor = "var(--ly-on-dark)",
  proximity = 140,
  strength = 0.8,
  className = "",
  style,
}: DotGridProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const reduced = useReducedMotion()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined

    const context = canvas.getContext("2d")
    // Canvas 不解析 CSS 变量，主题切换时需要重新读取令牌并重绘。
    const readColor = (value: string) => {
      const name = /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1]
      return parseHexColor(name ? getComputedStyle(canvas).getPropertyValue(name) : value)
    }
    let baseRgb = readColor(baseColor)
    let active = readColor(activeColor)
    let base = toCssColor(baseRgb)
    const reach = Math.max(1, proximity)
    const lift = Math.max(0, Math.min(1, strength)) * 14
    const step = Math.max(4, dotSize + gap)
    const half = dotSize / 2

    let dots: Dot[] = []
    let width = 0
    let height = 0
    let visible = false
    let pointer = { x: 0, y: 0, active: false }
    const eased = { x: 0, y: 0, presence: 0 }
    let hidden = document.hidden
    let onScreen = true

    const settled = () => {
      const presenceTarget = pointer.active ? 1 : 0
      return (
        Math.abs(eased.x - pointer.x) < 0.4 &&
        Math.abs(eased.y - pointer.y) < 0.4 &&
        Math.abs(eased.presence - presenceTarget) < 0.01
      )
    }

    const layout = () => {
      const rect = canvas.getBoundingClientRect()
      // display:none 或尚未布局时尺寸为 0：不建网格、不绘制，避免隐藏层空跑。
      if (rect.width <= 0 || rect.height <= 0) {
        visible = false
        width = 0
        height = 0
        dots = []
        return
      }
      visible = true
      width = Math.max(1, Math.round(rect.width))
      height = Math.max(1, Math.round(rect.height))
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      context?.setTransform(ratio, 0, 0, ratio, 0, 0)

      dots = []
      for (let y = step / 2; y < height; y += step) {
        for (let x = step / 2; x < width; x += step) {
          dots.push({ x, y })
        }
      }
    }

    const paint = () => {
      if (!context || !visible) return
      context.clearRect(0, 0, width, height)
      for (const dot of dots) {
        const dx = dot.x - eased.x
        const dy = dot.y - eased.y
        const distance = Math.hypot(dx, dy)
        const weight =
          eased.presence > 0 && distance < reach ? (1 - distance / reach) ** 2 * eased.presence : 0
        const safeDistance = distance || 1
        const offset = weight * lift
        context.beginPath()
        context.fillStyle = weight > 0.02 ? toCssColor(mixColor(baseRgb, active, weight)) : base
        context.arc(
          dot.x + (dx / safeDistance) * offset,
          dot.y + (dy / safeDistance) * offset,
          half * (1 + weight * 0.5),
          0,
          Math.PI * 2,
        )
        context.fill()
      }
    }

    const loop = createFrameLoop((delta) => {
      if (hidden || !onScreen || !visible) return false
      const follow = Math.min(1, delta / MOTION_FOLLOW_MS)
      eased.x += (pointer.x - eased.x) * follow
      eased.y += (pointer.y - eased.y) * follow
      const presenceTarget = pointer.active ? 1 : 0
      eased.presence += (presenceTarget - eased.presence) * Math.min(1, delta / MOTION_FOLLOW_MS)
      if (Math.abs(eased.presence - presenceTarget) < 0.01) eased.presence = presenceTarget
      paint()
      return !settled()
    })

    const wake = () => {
      if (hidden || !onScreen || !visible || settled()) return
      loop.wake()
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!visible) return
      const rect = canvas.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      const margin = reach * 0.5
      const inside =
        x >= -margin && y >= -margin && x <= rect.width + margin && y <= rect.height + margin
      pointer = { x, y, active: inside }
      wake()
    }

    const onPointerLeave = () => {
      pointer = { ...pointer, active: false }
      wake()
    }

    const onVisibilityChange = () => {
      hidden = document.hidden
      if (hidden) loop.stop()
      else wake()
    }

    const themeObserver = new MutationObserver(() => {
      baseRgb = readColor(baseColor)
      base = toCssColor(baseRgb)
      active = readColor(activeColor)
      paint()
    })
    themeObserver.observe(document.documentElement, { attributeFilter: ["data-ly-mode"] })

    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            layout()
            if (!visible) {
              loop.stop()
              return
            }
            paint()
          })
        : null
    resizeObserver?.observe(canvas)

    const intersectionObserver =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            onScreen = entries.some((entry) => entry.isIntersecting)
            if (!onScreen) loop.stop()
          })
        : null
    intersectionObserver?.observe(canvas)

    layout()
    paint()

    if (!reduced) {
      window.addEventListener("pointermove", onPointerMove, { passive: true })
      canvas.addEventListener("pointerleave", onPointerLeave)
    }
    document.addEventListener("visibilitychange", onVisibilityChange)

    return () => {
      loop.stop()
      themeObserver.disconnect()
      resizeObserver?.disconnect()
      intersectionObserver?.disconnect()
      window.removeEventListener("pointermove", onPointerMove)
      canvas.removeEventListener("pointerleave", onPointerLeave)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [dotSize, gap, baseColor, activeColor, proximity, strength, reduced])

  return (
    <div className={`relative h-full w-full ${className}`.trim()} style={style}>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 block h-full w-full"
      />
    </div>
  )
}

export default DotGrid
