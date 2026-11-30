import { useEffect, useRef, useState, type CSSProperties, type ElementType } from "react"

import "./motion.css"
import { MOTION_STAGGER_MS, motionVars, type MotionDuration } from "./tokens"
import { useReducedMotion } from "./useReducedMotion"

export type BlurTextSplit = "words" | "letters"

export interface BlurTextProps {
  text: string
  /** 按词或按字拆分，默认按词 */
  split?: BlurTextSplit
  /** 相邻单位的动画起始间隔，单位 ms */
  stagger?: number
  /** 起始模糊半径，单位 px */
  blur?: number
  /** 起始下移距离，单位 px */
  distance?: number
  /** 进入视口后才播放，默认 true */
  revealOnView?: boolean
  /** 时长档位，默认 slow；页面入场标题传 reveal */
  duration?: MotionDuration
  as?: ElementType
  className?: string
  style?: CSSProperties
}

interface Piece {
  key: string
  content: string
  index: number
}

const splitText = (text: string, split: BlurTextSplit): Piece[] => {
  if (split === "letters") {
    return Array.from(text).map((char, index) => ({
      key: `char-${index}`,
      content: char === " " ? "\u00a0" : char,
      index,
    }))
  }
  const words = text.split(" ")
  return words.map((word, index) => ({
    key: `word-${index}`,
    content: index === words.length - 1 ? word : `${word}\u00a0`,
    index,
  }))
}

/**
 * 逐词 / 逐字模糊浮现。
 *
 * 动画由一条 CSS keyframes 加逐片 `animation-delay` 驱动，不用 JS 定时器轮询；
 * 减少动态效果时整段不加动画类，直接显示终值；
 * 卸载时只断开 IntersectionObserver，没有遗留监听与定时器。
 */
const BlurText = ({
  text,
  split = "words",
  stagger = MOTION_STAGGER_MS,
  blur = 8,
  distance = 12,
  revealOnView = true,
  duration = "slow",
  as: Tag = "span",
  className = "",
  style,
}: BlurTextProps) => {
  const reduced = useReducedMotion()
  const rootRef = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(() => !revealOnView)
  const pieces = splitText(text, split)
  const animated = visible && !reduced

  useEffect(() => {
    if (visible) return undefined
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
  }, [visible])

  return (
    <Tag
      ref={rootRef}
      className={className}
      style={style}
      data-motion-state={animated ? "animated" : "static"}
    >
      <span className="sr-only">{text}</span>
      {pieces.map((piece) => (
        <span
          key={piece.key}
          aria-hidden="true"
          className={
            animated
              ? "motion-blur-text inline-block will-change-[transform,filter,opacity]"
              : "inline-block"
          }
          style={
            {
              animationDelay: `${piece.index * stagger}ms`,
              "--blur-text-blur": `${blur}px`,
              "--blur-text-shift": `${distance}px`,
              ...motionVars(duration),
            } as CSSProperties
          }
        >
          {piece.content}
        </span>
      ))}
    </Tag>
  )
}

export default BlurText
