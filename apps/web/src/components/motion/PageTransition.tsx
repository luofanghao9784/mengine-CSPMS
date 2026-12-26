import { type CSSProperties, type HTMLAttributes, type ReactNode } from "react"

import "./motion.css"
import { motionVars } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export interface PageTransitionProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode
}

/**
 * 页面过渡：切换路由时给内容区一段进入动效（淡入 + 轻微上移）。
 *
 * 时长与缓动来自动效令牌；开启「减少动态效果」时不加动画类，内容直接呈现。
 * 组件不监听任何全局事件，也没有定时器，卸载无残留。
 */
export function PageTransition({ children, className = "", style, ...rest }: PageTransitionProps) {
  const reduced = useReducedMotion()
  const transitionStyle: CSSProperties = { ...motionVars("normal"), ...style }

  return (
    <div
      className={`${reduced ? "" : "motion-page-enter"} ${className}`.trim()}
      style={transitionStyle}
      data-motion-state={reduced ? "static" : "animated"}
      {...rest}
    >
      {children}
    </div>
  )
}

export interface SlidingIndicatorProps extends HTMLAttributes<HTMLSpanElement> {
  /** 指示器相对容器左边的位置，单位 px */
  x?: number
  /** 指示器宽度，单位 px */
  width?: number
  /** 是否显示；不显示时保留过渡，避免突然消失又出现 */
  visible?: boolean
}

/**
 * 滑动选中指示器：给 tab、分段控件之类的选中态做一条会滑动的高亮。
 *
 * 位置与宽度变化交给 CSS transition，不逐帧算；开启「减少动态效果」时不加过渡类。
 * 本组件只做表现，不读也不改选中状态，业务侧把 x / width 传进来即可。
 */
export function SlidingIndicator({
  x = 0,
  width = 0,
  visible = true,
  className = "",
  style,
  ...rest
}: SlidingIndicatorProps) {
  const reduced = useReducedMotion()

  return (
    <span
      aria-hidden="true"
      className={`${reduced ? "" : "motion-sliding-indicator"} pointer-events-none absolute ${
        visible ? "opacity-100" : "opacity-0"
      } ${className}`.trim()}
      style={
        {
          transform: `translate3d(${x}px, 0, 0)`,
          width: `${Math.max(0, width)}px`,
          ...motionVars("normal"),
          ...style,
        } as CSSProperties
      }
      data-motion-state={reduced ? "static" : "animated"}
      {...rest}
    />
  )
}
