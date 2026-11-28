import { MOTION_EASING_POINTS } from "./tokens"

export type CubicBezierPoints = readonly [number, number, number, number]

const coordinate = (t: number, p1: number, p2: number): number => {
  const inverse = 1 - t
  return 3 * inverse * inverse * t * p1 + 3 * inverse * t * t * p2 + t * t * t
}

/**
 * 把 tokens 里的控制点包装成 (进度 0~1) => (缓动后进度) 的函数。
 * 指针跟随、计数这类用 rAF 逐帧算值的动效靠它保持与 CSS 相同的缓动曲线。
 * 求 t 的解法是「二分 20 次」，进度分辨率 1e-6，足够逐帧渲染。
 */
export function createEasing(points: CubicBezierPoints = MOTION_EASING_POINTS) {
  const [x1, y1, x2, y2] = points

  return (progress: number): number => {
    const target = Math.min(1, Math.max(0, progress))
    if (target === 0 || target === 1) return target

    let low = 0
    let high = 1
    for (let i = 0; i < 20; i += 1) {
      const middle = (low + high) / 2
      if (coordinate(middle, x1, x2) < target) low = middle
      else high = middle
    }

    return coordinate((low + high) / 2, y1, y2)
  }
}

export const easeStandard = createEasing()
