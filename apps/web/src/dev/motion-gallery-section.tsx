import { useState, type ReactNode } from "react"

import {
  BlurText,
  CountUp,
  DotGrid,
  Magnet,
  PageTransition,
  ShinyText,
  SlidingIndicator,
  SpotlightCard,
} from "@/components/motion"
import { MOTION_DURATION_MS, MOTION_EASING } from "@/components/motion/tokens"

const TABS = ["总览", "项目", "台账"] as const
const TAB_WIDTH = 96

/** 与 components-gallery.tsx 里的 Section 保持同样的视觉，仅本文件内部使用。 */
function MotionSection({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="rounded-xl bg-card p-6 ring-1 ring-foreground/10">
      <h2 className="ly-headline font-semibold text-foreground">{title}</h2>
      <p className="mt-1 ly-footnote text-muted-foreground">{hint}</p>
      <div className="mt-5">{children}</div>
    </section>
  )
}

/**
 * 动效组件示例（F-07），作为 `/components` 开发示例页里的一个区块。
 *
 * 由 components-gallery.tsx 引入，因此同样只在 dev 下动态载入，生产构建不含本区块。
 * 页面内文字全部是编造的演示文案。
 */
export function MotionGallerySection() {
  const [tab, setTab] = useState(0)
  const tokens = Object.entries(MOTION_DURATION_MS)
    .map(([name, value]) => `${name}=${value}ms`)
    .join("，")

  return (
    <div id="motion" className="grid gap-5">
      <MotionSection title="动效组件（F-07）" hint={`时长只有三档（${tokens}），缓动统一 ${MOTION_EASING}。`}>
        <div className="grid gap-5">
          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">ShinyText · 扫光标题</div>
            <ShinyText text="测试-扫光标题（演示）" className="ly-large-title font-semibold" color="var(--foreground)" />
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">BlurText · 逐字模糊浮现</div>
            <BlurText
              text="测试-监理记录逐字浮现（演示）"
              split="letters"
              revealOnView={false}
              className="ly-large-title font-semibold"
            />
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">CountUp · 数字滚动</div>
            <div className="flex gap-8 ly-large-title font-semibold">
              <CountUp to={1280} startOnView={false} separator="," />
              <CountUp to={93.5} decimals={1} startOnView={false} suffix="%" />
            </div>
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">Magnet · 指针靠近时轻微吸附</div>
            <Magnet padding={80} maxOffset={10} strength={5}>
              <button
                type="button"
                className="rounded-lg bg-primary px-4 py-2 ly-body text-primary-foreground"
              >
                测试-磁吸按钮（演示）
              </button>
            </Magnet>
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">SpotlightCard · 跟随指针的聚光</div>
            <SpotlightCard
              className="rounded-xl border p-5"
              spotlightColor="color-mix(in srgb, var(--ly-amber) 35%, transparent)"
              spotlightSize={220}
              intensity={0.5}
            >
              <p className="ly-body">测试-把指针移进这张卡片（演示）</p>
            </SpotlightCard>
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">
              滑动选中指示器 · 供 F-08 的 tab 与分段控件使用
            </div>
            <div className="relative flex w-fit gap-2 border-b pb-1">
              <SlidingIndicator
                x={tab * (TAB_WIDTH + 8)}
                width={TAB_WIDTH}
                className="bottom-0 h-0.5 bg-primary"
              />
              {TABS.map((item, index) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setTab(index)}
                  className="h-8 w-24 ly-body text-muted-foreground"
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">
              DotGrid · 离屏或页面不可见时自动暂停
            </div>
            <div className="h-48 overflow-hidden rounded-xl border">
              <DotGrid dotSize={3} gap={18} baseColor="var(--ly-ink-3)" activeColor="var(--ly-amber)" proximity={120} />
            </div>
          </div>

          <div>
            <div className="mb-2 ly-footnote font-medium text-muted-foreground">
              PageTransition · 页面切换进入动效（内容区包一层即可）
            </div>
            <PageTransition className="rounded-lg border border-dashed p-4 ly-body text-muted-foreground">
              测试-页面过渡容器（演示）
            </PageTransition>
          </div>
        </div>
      </MotionSection>
    </div>
  )
}
