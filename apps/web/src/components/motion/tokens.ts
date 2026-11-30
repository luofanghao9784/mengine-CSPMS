/**
 * 动效令牌：全站动效时长与缓动的唯一定义处。
 *
 * 规矩：
 * - 时长分 150 / 200 / 300 / 600ms 四档，缓动统一 cubic-bezier(0.2, 0.8, 0.2, 1)；
 * - 组件、页面过渡、滑动指示器都从这里取值，不在各自的文件里写死时长；
 * - 组件把令牌写成元素上的 `--motion-duration` / `--motion-ease`，
 *   `motion.css` 只用 var() 引用，所以样式表和 `index.css` 里都不再出现毫秒字面量；
 *   `tokens.test.ts` 会检查这两处没有第二份定义。
 */
export const MOTION_DURATION_MS = {
  fast: 150,
  normal: 200,
  slow: 300,
  /**
   * 入场 / 数据展示：页面入场、数字滚动、进度条与比例条生长。
   * 比常规交互更长，让一次性出现的元素有清晰的节奏，但不用于悬停等微交互。
   */
  reveal: 600,
} as const

/** 指针跟随这类逐帧动效的回弹时间，同样只在这里定义，单位 ms。 */
export const MOTION_FOLLOW_MS = MOTION_DURATION_MS.normal

export type MotionDuration = keyof typeof MOTION_DURATION_MS

export const MOTION_DURATION_NAMES = ["fast", "normal", "slow", "reveal"] as const

export const MOTION_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)"

/** 缓动的四个控制点，供 rAF 逐帧求解与需要数组的地方使用。 */
export const MOTION_EASING_POINTS: readonly [number, number, number, number] = [0.2, 0.8, 0.2, 1]

/** 逐词 / 逐字动效里相邻单位的默认起始间隔，单位 ms。 */
export const MOTION_STAGGER_MS = 40

export const durationMs = (duration: MotionDuration = "normal"): number => MOTION_DURATION_MS[duration]

/** 供 rAF 按秒推进的地方使用。 */
export const durationSeconds = (duration: MotionDuration = "normal"): number =>
  MOTION_DURATION_MS[duration] / 1000

/**
 * 组件把令牌挂到元素的 CSS 自定义属性上，motion.css 里只用 var() 引用。
 * 这样时长仍然只有 tokens.ts 一处定义，样式表里不出现毫秒字面量。
 */
export const motionVars = (
  duration: MotionDuration = "normal",
): Record<"--motion-duration" | "--motion-ease", string> => ({
  "--motion-duration": `${MOTION_DURATION_MS[duration]}ms`,
  "--motion-ease": MOTION_EASING,
})

/** CSS transition 简写，例如 `transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)`。 */
export const cssTransition = (property: string, duration: MotionDuration = "normal"): string =>
  `${property} ${MOTION_DURATION_MS[duration]}ms ${MOTION_EASING}`
