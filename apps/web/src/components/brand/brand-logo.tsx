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
   * 替代文本。旁边已有可见中文名时传空串（装饰性）；没有文字时用「岚云监理管理系统」。
   */
  alt?: string
  className?: string
  dataSlot?: string
  /** 入场动效等需要的 CSS 变量写在这里，向下传给底板。 */
  style?: CSSProperties
}

/** 岚云 UI v1.7.1 蓝色玻璃标志，保留透明留白和原始宽高比。 */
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