import type { CSSProperties } from "react"
import { cn } from "cn"

const PLATE_SIZE = {
  sm: "size-8",
  md: "size-10",
  lg: "size-12",
} as const

const IMAGE_SIZE = {
  sm: "size-7",
  md: "size-8",
  lg: "size-10",
} as const

export type BrandLogoSize = keyof typeof PLATE_SIZE

export interface BrandLogoProps {
  /** 底板尺寸档位：侧栏用 sm（32px），登录页用 md（40px）或 lg（48px）。 */
  size?: BrandLogoSize
  /**
   * 替代文本。旁边已有可见中文名时传空串（装饰性）；没有文字时用「梦擎监理管理系统」。
   */
  alt?: string
  className?: string
  dataSlot?: string
  /** 入场动效等需要的 CSS 变量写在这里，向下传给底板。 */
  style?: CSSProperties
}

/**
 * 品牌 logo：透明底的蓝环安全帽单独放在一块浅色圆角底板上。
 *
 * 侧栏与登录页左栏都是深色背景，安全帽下的深色眼睛会和背景融在一起；
 * 底板只在这里画，不写进 png，保证同一张透明 logo 在浅色、深色模式都能看清。
 * 图片用 object-contain 且比底板小一圈，圆角裁剪不会切到蓝环。
 */
export function BrandLogo({
  size = "sm",
  alt = "",
  className,
  dataSlot = "brand-logo",
  style,
}: BrandLogoProps) {
  return (
    <span
      data-slot={dataSlot}
      style={style}
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white",
        PLATE_SIZE[size],
        className,
      )}
    >
      <img
        data-slot="brand-logo-image"
        src="/logo.png"
        alt={alt}
        width={512}
        height={512}
        className={cn("relative z-10 object-contain", IMAGE_SIZE[size])}
      />
    </span>
  )
}