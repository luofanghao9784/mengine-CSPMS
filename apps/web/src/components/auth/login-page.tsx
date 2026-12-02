import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react"
import { cn } from "cn"
import { ArrowRight, Eye, EyeOff, LoaderCircle, Lock, Phone } from "lucide-react"

import { BlurText, DotGrid, Magnet, PageTransition, ShinyText, cssTransition } from "@/components/motion"
import { BrandLogo } from "@/components/brand/brand-logo"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { BRAND_EN, BRAND_ZH } from "@/lib/brand"
import {
  LOGIN_FIELDS,
  PASSWORD_MIN_LENGTH,
  PHONE_MAX_LENGTH,
  PHONE_MIN_LENGTH,
  validateLogin,
  validateLoginField,
  type LoginErrors,
  type LoginField,
  type LoginValues,
} from "@/lib/login-validation"

export interface LoginSubmitPayload extends LoginValues {
  /** 「记住登录」当前状态；勾选时服务端签发 7 天令牌，前端写入 localStorage。 */
  remember: boolean
}

export interface LoginPageProps {
  /** 校验通过后调用；由会话层发登录请求。 */
  onSubmit?: (payload: LoginSubmitPayload) => void | Promise<void>
  /** 由调用方控制的提交中状态，与内部等待 onSubmit 的状态取并集。 */
  submitting?: boolean
  /** 由调用方注入的提交失败提示，显示在表单顶部错误提示位。 */
  submitError?: string
  /** 由调用方注入的普通提示（如改密成功），与错误提示共用同一格位。 */
  notice?: string
  /** 「修改密码」入口；由路由层打开改密弹窗。 */
  onChangePassword?: () => void
  className?: string
}

const IDS = {
  phone: "login-phone",
  phoneHint: "login-phone-hint",
  phoneError: "login-phone-error",
  password: "login-password",
  passwordHint: "login-password-hint",
  passwordError: "login-password-error",
  remember: "login-remember",
  title: "login-title",
} as const

const FIELD_HINTS: Record<LoginField, string> = {
  phone: `${PHONE_MIN_LENGTH}–${PHONE_MAX_LENGTH} 位，不能包含空格`,
  password: `至少 ${PASSWORD_MIN_LENGTH} 位`,
}

const FIELD_LABELS: Record<LoginField, string> = {
  phone: "电话号",
  password: "密码",
}

/** 「重置密码」的提示文案；立达原文用半角标点，这里是我们的全角口径。 */
const RESET_PASSWORD_NOTICE = "重置密码功能待实现，请联系管理员"

/**
 * DotGrid 只接受 `#rrggbb` 这类字面量（`parseHexColor` 不解析 CSS 变量），
 * 所以这里内联一份与 `index.css` 的 `--brand-500` 同值的色标，供点阵点亮时使用。
 * 主题色改档时两处要一起改，`theme-tokens.test.ts` 管的是 index.css 那一侧。
 */
const DOT_ACTIVE_COLOR = "#e5671a"

interface FieldRowProps {
  field: LoginField
  id: string
  hintId: string
  errorId: string
  error?: string
  icon: ReactNode
  inputRef: RefObject<HTMLInputElement | null>
  value: string
  type: "tel" | "text" | "password"
  autoComplete: string
  disabled: boolean
  onChange: (value: string) => void
  /** 密码框右侧的显隐切换按钮 */
  trailing?: ReactNode
}

/** 单个字段：label、图标、输入框、说明文字与错误提示。 */
function FieldRow({
  field,
  id,
  hintId,
  errorId,
  error,
  icon,
  inputRef,
  value,
  type,
  autoComplete,
  disabled,
  onChange,
  trailing,
}: FieldRowProps) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[13px]">
        {FIELD_LABELS[field]}
      </Label>
      <div className="relative">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 flex -translate-y-1/2 text-muted-foreground [&>svg]:size-4"
        >
          {icon}
        </span>
        <Input
          ref={inputRef}
          id={id}
          type={type}
          name={field}
          autoComplete={autoComplete}
          disabled={disabled}
          value={value}
          className={cn("h-10 pl-9", trailing ? "pr-10" : "tnum")}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : hintId}
          onChange={(event) => onChange(event.target.value)}
        />
        {trailing}
      </div>
      {/* 说明文字与错误提示叠在同一格：出错时只换文字，不新增一行，卡片高度不变。 */}
      <div className="grid">
        <p
          id={hintId}
          className={cn(
            "col-start-1 row-start-1 text-xs text-muted-foreground",
            error && "invisible",
          )}
        >
          {FIELD_HINTS[field]}
        </p>
        {error ? (
          <p
            id={errorId}
            role="alert"
            className="col-start-1 row-start-1 text-xs text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}

/**
 * 登录页（F-10）。
 *
 * - 只做界面：不发请求、不写任何令牌存储、不预填任何账号，提交回调由 props 注入；
 * - 校验只用 `@/lib/login-validation` 里的规则（电话号 3–20 位、密码至少 6 位）；
 * - 动效全部来自 `@/components/motion`，开启「减少动态效果」时自动关掉入场动画；
 * - 不含平台级 / 公司级等层级选项，「系统」下拉待层级方案确定后再加。
 */
export function LoginPage({
  onSubmit,
  submitting = false,
  submitError,
  notice,
  onChangePassword,
  className,
}: LoginPageProps) {
  const [values, setValues] = useState<LoginValues>({ phone: "", password: "" })
  const [errors, setErrors] = useState<LoginErrors>({})
  const [attempted, setAttempted] = useState(false)
  const [remember, setRemember] = useState(false)
  const [passwordShown, setPasswordShown] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<string | undefined>(undefined)
  /** 「重置密码」只在登录页内提示，不调用接口；与外部 notice 共用同一格位。 */
  const [resetNotice, setResetNotice] = useState(false)
  const phoneRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  const busy = pending || submitting
  const message = resetNotice ? undefined : (submitError ?? failed)
  const activeNotice = resetNotice ? RESET_PASSWORD_NOTICE : notice
  const showNotice = message === undefined && activeNotice !== undefined && activeNotice.length > 0

  const updateField = (field: LoginField, value: string) => {
    setValues((previous) => ({ ...previous, [field]: value }))
    setFailed(undefined)
    if (!attempted) return
    setErrors((previous) => {
      const next = { ...previous }
      const fieldMessage = validateLoginField(field, value)
      if (fieldMessage) next[field] = fieldMessage
      else delete next[field]
      return next
    })
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return

    setAttempted(true)
    setFailed(undefined)
    setResetNotice(false)
    const nextErrors = validateLogin(values)
    setErrors(nextErrors)
    const firstInvalid = LOGIN_FIELDS.find((field) => nextErrors[field])
    if (firstInvalid) {
      const target = firstInvalid === "phone" ? phoneRef : passwordRef
      target.current?.focus()
      return
    }

    if (!onSubmit) return

    setPending(true)
    try {
      await onSubmit({ ...values, remember })
    } catch {
      setFailed("登录提交失败，请稍后再试")
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      className={cn(
        "relative flex min-h-dvh w-full items-center overflow-hidden bg-ink-950 px-6 py-12",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 [mask-image:radial-gradient(ellipse_75%_75%_at_35%_50%,black,transparent)]"
      >
        <DotGrid
          dotSize={3}
          gap={22}
          baseColor="#2c3442"
          activeColor={DOT_ACTIVE_COLOR}
          proximity={150}
          strength={0.7}
        />
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-48 -left-24 size-[560px] rounded-full bg-brand-600/25 blur-[120px]"
      />
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-500/70 to-transparent"
      />

      <div className="relative mx-auto flex w-full max-w-[1120px] flex-col items-center justify-center gap-12 lg:flex-row lg:justify-between lg:gap-16">
        <div className="max-w-lg text-center lg:text-left">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-brand-500" />
            <ShinyText text="工程监理 · 数字化作业平台" color="#9aa3b2" shineColor="#ffffff" />
          </span>
          <BrandLogo size="md" alt="" className="mt-6" />
          <BlurText
            as="h1"
            text={BRAND_ZH}
            split="letters"
            revealOnView={false}
            className="mt-4 block text-4xl font-semibold tracking-tight text-white sm:text-5xl"
          />
          <p
            data-slot="login-brand-en"
            className="mt-2 whitespace-nowrap text-sm leading-[1.5] text-ink-300"
          >
            {BRAND_EN}
          </p>
          <p className="mt-4 text-base leading-7 text-ink-300">
            现场巡视、旁站与审批全程留痕，公司统管多项目、项目级支撑现场作业。
          </p>
        </div>

        <PageTransition className="w-full max-w-[380px] shrink-0">
          <div className="rounded-xl bg-card p-8 shadow-2xl ring-1 ring-black/10">
            <h2 id={IDS.title} className="text-lg font-semibold text-card-foreground">
              登录
            </h2>
            {/* 副标题与提交失败提示共用一格：出错时只换文字，卡片高度不变。 */}
            <div className="mt-0.5 grid text-[13px]">
              <p
                className={cn(
                  "col-start-1 row-start-1 text-muted-foreground",
                  (message || showNotice) && "invisible",
                )}
              >
                使用公司分配的账号登录
              </p>
              {message ? (
                <p role="alert" className="col-start-1 row-start-1 text-destructive">
                  {message}
                </p>
              ) : showNotice ? (
                <p role="status" className="col-start-1 row-start-1 text-brand-700">
                  {activeNotice}
                </p>
              ) : null}
            </div>

            <form
              className="mt-5 space-y-4"
              noValidate
              aria-labelledby={IDS.title}
              onSubmit={handleSubmit}
            >
              <FieldRow
                field="phone"
                id={IDS.phone}
                hintId={IDS.phoneHint}
                errorId={IDS.phoneError}
                error={errors.phone}
                icon={<Phone />}
                inputRef={phoneRef}
                value={values.phone}
                type="tel"
                autoComplete="username"
                disabled={busy}
                onChange={(value) => updateField("phone", value)}
              />

              <FieldRow
                field="password"
                id={IDS.password}
                hintId={IDS.passwordHint}
                errorId={IDS.passwordError}
                error={errors.password}
                icon={<Lock />}
                inputRef={passwordRef}
                value={values.password}
                type={passwordShown ? "text" : "password"}
                autoComplete="current-password"
                disabled={busy}
                onChange={(value) => updateField("password", value)}
                trailing={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                    aria-label={passwordShown ? "隐藏密码" : "显示密码"}
                    aria-pressed={passwordShown}
                    aria-controls={IDS.password}
                    disabled={busy}
                    onClick={() => setPasswordShown((shown) => !shown)}
                  >
                    {passwordShown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </Button>
                }
              />

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={IDS.remember}
                    checked={remember}
                    disabled={busy}
                    onCheckedChange={setRemember}
                  />
                  <Label
                    htmlFor={IDS.remember}
                    className="text-[13px] font-normal text-muted-foreground"
                  >
                    记住登录（7 天）
                  </Label>
                </div>
                <button
                  type="button"
                  className="rounded-sm text-xs text-brand-700 underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
                  aria-disabled={onChangePassword ? undefined : true}
                  onClick={() => {
                    setResetNotice(false)
                    onChangePassword?.()
                  }}
                >
                  修改密码
                </button>
              </div>

              {/* 立达登录页提供「忘记密码？ 重置密码」入口；与「修改密码」相邻，只做提示，不发请求。 */}
              <div className="flex items-center justify-end gap-1 text-xs">
                <span className="text-muted-foreground">忘记密码？</span>
                <button
                  type="button"
                  className="rounded-sm text-brand-700 underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => {
                    setFailed(undefined)
                    setResetNotice(true)
                  }}
                >
                  重置密码
                </button>
              </div>

              <Magnet
                className="w-full"
                innerClassName="w-full"
                style={{ display: "block" }}
                padding={40}
                maxOffset={6}
                strength={4}
              >
                <Button type="submit" className="h-10 w-full" disabled={busy} aria-busy={busy}>
                  {busy ? (
                    <>
                      <LoaderCircle aria-hidden="true" className="animate-spin" />
                      登录中…
                    </>
                  ) : (
                    <>
                      登录
                      <ArrowRight
                        aria-hidden="true"
                        style={{ transition: cssTransition("transform", "fast") }}
                        className="group-hover/button:translate-x-0.5"
                      />
                    </>
                  )}
                </Button>
              </Magnet>
            </form>
          </div>
        </PageTransition>
      </div>
    </div>
  )
}

export default LoginPage
