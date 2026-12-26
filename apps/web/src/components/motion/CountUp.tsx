import { useEffect, useRef, useState, type HTMLAttributes } from "react"

import { easeStandard } from "./easing"
import { durationMs, type MotionDuration } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export interface CountUpProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** 终值 */
  to: number
  /** 起始值，默认 0 */
  from?: number
  /** 小数位数，默认按 from / to 的小数位取较大者 */
  decimals?: number
  /** 千分位分隔符，例如 "," */
  separator?: string
  prefix?: string
  suffix?: string
  /** 进入视口后才开始计数，默认 true；设为 false 时挂载即开始 */
  startOnView?: boolean
  /** 计数时长档位，默认 slow；页面里的数据展示传 reveal */
  duration?: MotionDuration
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const decimalsOf = (value: number): number => {
  const text = String(value)
  const dot = text.indexOf(".")
  return dot === -1 ? 0 : text.length - dot - 1
}

const formatValue = (value: number, decimals: number, separator: string): string => {
  const [int = "0", frac = ""] = Math.abs(value).toFixed(decimals).split(".")
  const grouped = separator ? int.replace(/\B(?=(\d{3})+(?!\d))/g, separator) : int
  const sign = value < 0 ? "-" : ""
  return `${sign}${grouped}${frac ? `.${frac}` : ""}`
}

/**
 * 数字滚动：从 `from` 平滑数到 `to`。
 *
 * - 减少动态效果时不做逐帧动画，直接显示终值（有用例覆盖）；
 * - 只在计数期间跑 rAF，到达终值后立刻停住，不常驻重绘；
 * - 卸载时取消 rAF 并断开 Observer，不留监听与定时器。
 */
const CountUp = ({
  to,
  from = 0,
  decimals,
  separator = "",
  prefix = "",
  suffix = "",
  startOnView = true,
  duration = "slow",
  className = "",
  ...rest
}: CountUpProps) => {
  const reduced = useReducedMotion()
  const rootRef = useRef<HTMLSpanElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const hasPlayed = useRef(false)
  const places = decimals ?? Math.max(decimalsOf(from), decimalsOf(to))
  const finalText = `${prefix}${formatValue(to, places, separator)}${suffix}`
  const initialText = `${prefix}${formatValue(from, places, separator)}${suffix}`
  const [started, setStarted] = useState(() => !startOnView)

  useEffect(() => {
    if (started || reduced) return undefined
    const element = rootRef.current
    if (!element || typeof IntersectionObserver !== "function") {
      setStarted(true)
      return undefined
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setStarted(true)
      observer.disconnect()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [started, reduced])

  useEffect(() => {
    const node = textRef.current
    if (!node) return undefined

    const paint = (value: number) => {
      const text = `${prefix}${formatValue(value, places, separator)}${suffix}`
      if (node.textContent !== text) node.textContent = text
    }

    if (!started && !reduced) return
    // 首次可见时才入场，接口刷新直接显示最新数值，避免反复归零。
    if (reduced || hasPlayed.current || from === to || document.hidden) {
      hasPlayed.current = true
      paint(to)
      return
    }

    const total = durationMs(duration)
    const span = to - from
    let frameId = 0
    let startedAt: number | null = null

    const step = (now: number) => {
      frameId = 0
      hasPlayed.current = true
      if (startedAt === null) startedAt = now
      const progress = clamp((now - startedAt) / total, 0, 1)
      paint(progress === 1 ? to : from + span * easeStandard(progress))
      if (progress < 1) frameId = requestAnimationFrame(step)
    }

    paint(from)
    frameId = requestAnimationFrame(step)

    return () => {
      cancelAnimationFrame(frameId)
      frameId = 0
    }
  }, [started, reduced, from, to, places, separator, prefix, suffix, duration])

  return (
    <span ref={rootRef} className={`tabular-nums ${className}`.trim()} {...rest}>
      <span ref={textRef} aria-hidden="true">{reduced ? finalText : initialText}</span>
      <span className="sr-only">{finalText}</span>
    </span>
  )
}

export default CountUp
