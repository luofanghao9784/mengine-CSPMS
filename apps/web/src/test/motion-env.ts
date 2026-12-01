import { vi } from "vitest"

const LG_MEDIA_QUERY = "(min-width: 1024px)"
const REDUCE_MOTION_QUERY = "(prefers-reduced-motion: reduce)"

export interface MediaQueryStub {
  /** 当前是否命中减少动态效果 */
  matches: boolean
  /** 切换减少动态效果并派发 change */
  set: (matches: boolean) => void
  /** 当前是否视为 lg 视口（min-width: 1024px） */
  lgUp: boolean
  /** 切换 lg 视口并派发 change */
  setLgUp: (matches: boolean) => void
  /** 断言用：注册过多少个 change 监听 */
  listenerCount: () => number
}

function matchesQuery(media: string, reduce: boolean, lgUp: boolean): boolean {
  if (media.includes("prefers-reduced-motion")) {
    return reduce
  }
  if (media.includes("min-width: 1024px")) {
    return lgUp
  }
  return false
}

/**
 * 测试用 matchMedia：支持 `(prefers-reduced-motion: reduce)` 与 `(min-width: 1024px)`。
 */
export function stubMatchMedia(reduce: boolean, lgUp = true): MediaQueryStub {
  const listenersByMedia = new Map<string, Set<(event: MediaQueryListEvent) => void>>()
  const reduceState = { matches: reduce }
  const lgState = { matches: lgUp }

  const listenersFor = (media: string) => {
    let set = listenersByMedia.get(media)
    if (set === undefined) {
      set = new Set()
      listenersByMedia.set(media, set)
    }
    return set
  }

  const notify = (media: string, matches: boolean) => {
    for (const listener of listenersFor(media)) {
      listener({ matches, media } as MediaQueryListEvent)
    }
  }

  const query = (media: string): MediaQueryList => {
    const matches = matchesQuery(media, reduceState.matches, lgState.matches)
    return {
      media,
      matches,
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listenersFor(media).add(listener)
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listenersFor(media).delete(listener)
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => {
        listenersFor(media).add(listener)
      },
      removeListener: (listener: (event: MediaQueryListEvent) => void) => {
        listenersFor(media).delete(listener)
      },
      dispatchEvent: () => false,
    } as unknown as MediaQueryList
  }

  vi.stubGlobal("matchMedia", vi.fn(query))

  return {
    get matches() {
      return reduceState.matches
    },
    set(matches: boolean) {
      reduceState.matches = matches
      notify(REDUCE_MOTION_QUERY, matches)
    },
    get lgUp() {
      return lgState.matches
    },
    setLgUp(matches: boolean) {
      lgState.matches = matches
      notify(LG_MEDIA_QUERY, matches)
    },
    listenerCount: () =>
      Array.from(listenersByMedia.values()).reduce((total, set) => total + set.size, 0),
  }
}

/** jsdom 没有 IntersectionObserver；用这个假的让「进入视口」由用例手动触发。 */
export function stubIntersectionObserver() {
  const instances: Array<{ callback: IntersectionObserverCallback; targets: Element[] }> = []

  class FakeIntersectionObserver implements Partial<IntersectionObserver> {
    readonly targets: Element[] = []

    constructor(callback: IntersectionObserverCallback) {
      instances.push({ callback, targets: this.targets })
    }

    observe(target: Element) {
      this.targets.push(target)
    }

    unobserve() {}

    disconnect() {
      this.targets.length = 0
    }

    takeRecords() {
      return []
    }
  }

  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver)

  return {
    /** 让所有被观察元素「进入视口」 */
    intersectAll() {
      for (const instance of instances) {
        instance.callback(
          instance.targets.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
          {} as IntersectionObserver,
        )
      }
    },
    /** 让所有被观察元素「离开视口」 */
    leaveAll() {
      for (const instance of instances) {
        instance.callback(
          instance.targets.map((target) => ({ isIntersecting: false, target }) as IntersectionObserverEntry),
          {} as IntersectionObserver,
        )
      }
    },
    instances,
  }
}

/** jsdom 没有实现 canvas 2d，用这个桩让 DotGrid 真正执行绘制代码（而不是在 getContext 处提前返回）。 */
export function stubCanvas2d(size: { width: number; height: number } = { width: 300, height: 200 }) {
  const calls: string[] = []
  const context = {
    setTransform: () => calls.push("setTransform"),
    clearRect: () => calls.push("clearRect"),
    beginPath: () => calls.push("beginPath"),
    arc: () => calls.push("arc"),
    fill: () => calls.push("fill"),
    fillStyle: "",
  }

  const getContext = vi.fn((type: string) => (type === "2d" ? context : null))
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    getContext as unknown as HTMLCanvasElement["getContext"],
  )
  // jsdom 里所有元素尺寸都是 0，点阵会算成空网格；给画布一个固定的假尺寸。
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: size.width,
    height: size.height,
    right: size.width,
    bottom: size.height,
    toJSON: () => ({}),
  })

  return {
    context,
    /** 画布的绘制次数（每次 fill 一次） */
    paints: () => calls.filter((call) => call === "fill").length,
    reset: () => {
      calls.length = 0
    },
  }
}

const MOTION_EVENT_TYPES = new Set([
  "pointermove",
  "pointerleave",
  "pointerout",
  "pointerdown",
  "pointerup",
  "visibilitychange",
  "scroll",
  "blur",
  "focusin",
  "focusout",
])

/**
 * 记录 window / document / documentElement 以及额外指定元素上的「动效相关」监听，
 * 用于断言卸载后没有遗留。
 *
 * 只统计动效组件会订阅的事件：React 19 与 jsdom 自己也会挂一批内部监听
 * （输入法、selectionchange 等），那些不属于本组件库，混进来只会让断言失真。
 */
export function trackAllListeners(extraTargets: () => EventTarget[] = () => []) {
  const allowed = () => new Set<EventTarget>([window, document, document.documentElement, ...extraTargets()])
  const added: Array<{ target: EventTarget; type: string; handler: unknown }> = []
  const removed: Array<{ target: EventTarget; type: string; handler: unknown }> = []
  const watched = (target: EventTarget, type: string) => allowed().has(target) && MOTION_EVENT_TYPES.has(type)

  const originalAdd = EventTarget.prototype.addEventListener
  const originalRemove = EventTarget.prototype.removeEventListener

  const addSpy = vi
    .spyOn(EventTarget.prototype, "addEventListener")
    .mockImplementation(function add(
      this: EventTarget,
      type: string,
      handler: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (watched(this, type)) added.push({ target: this, type, handler })
      originalAdd.call(this, type, handler, options)
    })

  const removeSpy = vi
    .spyOn(EventTarget.prototype, "removeEventListener")
    .mockImplementation(function remove(
      this: EventTarget,
      type: string,
      handler: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ) {
      if (watched(this, type)) removed.push({ target: this, type, handler })
      originalRemove.call(this, type, handler, options)
    })

  return {
    /** 卸载后仍然挂着的监听描述，例如 "window:pointermove" */
    leaked(): string[] {
      const label = (target: EventTarget) =>
        target === window ? "window" : target === document ? "document" : "element"
      return added
        .filter(
          (item) =>
            !removed.some(
              (gone) => gone.target === item.target && gone.type === item.type && gone.handler === item.handler,
            ),
        )
        .map((item) => `${label(item.target)}:${item.type}`)
    },
    restore() {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    },
  }
}

/** jsdom 没有 rAF 的真实时间轴推进，用例里用这个记录调用次数，判断「是否还在重绘」。 */
export function stubAnimationFrame() {
  const callbacks = new Map<number, FrameRequestCallback>()
  let nextId = 1

  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextId
    nextId += 1
    callbacks.set(id, callback)
    return id
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    callbacks.delete(id)
  })

  return {
    /** 还有多少个待执行的帧回调 */
    pending: () => callbacks.size,
    /** 推进一帧（时间戳由用例给） */
    flush(time: number) {
      const current = [...callbacks.entries()]
      callbacks.clear()
      for (const [, callback] of current) callback(time)
    },
  }
}
