import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes } from "react"

import "./motion.css"
import { motionVars } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export interface ShinyTextProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  text: string
  /** 底色文字颜色 */
  color?: string
  /** 扫过的高光颜色 */
  shineColor?: string
  /** 高光角度，单位 deg */
  angle?: number
  disabled?: boolean
}

/**
 * 扫光文字：进入视口时高光沿文字扫过一遍。
 *
 * 只用一条 CSS 动画（background-position）驱动，不跑 JS 帧循环，也不会无限重绘；
 * 减少动态效果时不加动画类，文字保持普通纯色。
 */
const ShinyText = ({
  text,
  color = "currentColor",
  shineColor = "var(--ly-on-dark)",
  angle = 100,
  disabled = false,
  className = "",
  style,
  ...rest
}: ShinyTextProps) => {
  const reduced = useReducedMotion()
  const rootRef = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const animated = visible && !reduced && !disabled

  useEffect(() => {
    const element = rootRef.current
    if (!element || typeof IntersectionObserver !== "function") {
      setVisible(true)
      return undefined
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setVisible(true)
      observer.disconnect()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <span
      ref={rootRef}
      className={`relative inline-block ${className}`.trim()}
      style={style}
      data-motion-state={animated ? "animated" : "static"}
      {...rest}
    >
      <span className="sr-only">{text}</span>
      <span
        aria-hidden="true"
        className={animated ? "motion-shiny-text" : undefined}
        style={
          animated
            ? ({
                color: "transparent",
                backgroundImage: `linear-gradient(${angle}deg, ${color} 35%, ${shineColor} 50%, ${color} 65%)`,
                ...motionVars("slow"),
              } as CSSProperties)
            : { color }
        }
      >
        {text}
      </span>
    </span>
  )
}

export default ShinyText
