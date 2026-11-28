/**
 * 一帧一帧推进的通用循环，供指针跟随类动效复用。
 *
 * 约定：`step` 每次拿到距上一帧的毫秒数，返回 true 表示还没稳定、需要下一帧，
 * 返回 false 就立刻停住（不再排帧），因此静止时不会有常驻重绘。
 * `stop()` 会取消已排的帧，组件卸载时调用。
 */
export interface FrameLoop {
  /** 确保循环在跑；已经在跑时是空操作 */
  wake: () => void
  /** 取消已排的帧并停住 */
  stop: () => void
}

export function createFrameLoop(step: (deltaMs: number, time: number) => boolean): FrameLoop {
  let frameId = 0
  let lastTime = 0

  const frame = (now: number) => {
    frameId = 0
    const delta = lastTime ? Math.min(64, now - lastTime) : 16
    lastTime = now
    if (step(delta, now)) {
      frameId = requestAnimationFrame(frame)
      return
    }
    lastTime = 0
  }

  return {
    wake() {
      if (frameId) return
      lastTime = 0
      frameId = requestAnimationFrame(frame)
    },
    stop() {
      cancelAnimationFrame(frameId)
      frameId = 0
      lastTime = 0
    },
  }
}
