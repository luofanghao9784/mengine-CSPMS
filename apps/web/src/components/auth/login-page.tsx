import { lazy, Suspense, useState, type FormEvent, type ReactNode } from "react"
import { AffixField, LoginCard, Stack, Stage } from "@lanyun/ui"
import { cn } from "cn"
import { ArrowRight, Eye, EyeOff, Lock, Phone } from "lucide-react"

import { BlurText, PageTransition, ShinyText } from "@/components/motion"
import { BrandLogo } from "@/components/brand/brand-logo"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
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

const LocalDemoLogin =
  import.meta.env.DEV && import.meta.env.MODE === "development" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)
    ? lazy(() => import("@/dev/local-demo-login"))
    : null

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

/** 点击「重置密码」后的固定提示：不暴露手机号是否存在，也不调接口；与 PC-5 的口径一致。 */
const FORGOT_PASSWORD_NOTICE = "请联系管理员重置密码"

interface FieldRowProps {
  field: LoginField
  id: string
  hintId: string
  errorId: string
  error?: string
  icon: ReactNode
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
  value,
  type,
  autoComplete,
  disabled,
  onChange,
  trailing,
}: FieldRowProps) {
  const labelId = `${id}-label`
  return (
    <Stack gap="xs">
      <Label id={labelId} htmlFor={id} className="ly-body">
        {FIELD_LABELS[field]}
      </Label>
      <AffixField
        id={id}
        type={type}
        name={field}
        autoComplete={autoComplete}
        disabled={disabled}
        value={value}
        prefix={icon}
        suffix={trailing}
        className={cn("min-h-(--ly-control-lg)", field === "phone" && "tnum")}
        invalid={Boolean(error)}
        aria-labelledby={labelId}
        aria-describedby={error ? errorId : hintId}
        onChange={(event) => onChange(event.target.value)}
      />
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
            className="col-start-1 row-start-1 ly-footnote text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </Stack>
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
  className,
}: LoginPageProps) {
  const [values, setValues] = useState<LoginValues>({ phone: "", password: "" })
  const [errors, setErrors] = useState<LoginErrors>({})
  const [attempted, setAttempted] = useState(false)
  const [remember, setRemember] = useState(false)
  const [passwordShown, setPasswordShown] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<string | undefined>(undefined)
  const [forgotNoticeVisible, setForgotNoticeVisible] = useState(false)

  const [demoPending, setDemoPending] = useState(false)
  const manualPending = pending || submitting
  const busy = manualPending || demoPending
  const message = submitError ?? failed
  const activeNotice = forgotNoticeVisible ? FORGOT_PASSWORD_NOTICE : notice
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
    const nextErrors = validateLogin(values)
    setErrors(nextErrors)
    const firstInvalid = LOGIN_FIELDS.find((field) => nextErrors[field])
    if (firstInvalid) {
      const target = event.currentTarget.elements.namedItem(firstInvalid)
      if (target instanceof HTMLInputElement) target.focus()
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
    <Stage scene="architecture" className={cn("cspms-login", className)}>
      <div className="login-layout">
        <div className="login-brand">
          <BrandLogo size="lg" alt="" />
          <BlurText
            as="h1"
            text={BRAND_ZH}
            split="letters"
            blur={3}
            distance={4}
            revealOnView={false}
            className="mt-4 block ly-display font-semibold tracking-tight"
          />
          <p data-slot="login-brand-en" className="mt-1 ly-body leading-[1.5] whitespace-nowrap text-ink-300">
            {BRAND_EN}
          </p>
          <ShinyText className="mt-4 ly-headline" text="工程监理 · 数字化作业平台"
            color="var(--ly-ink-2)" shineColor="var(--ly-blue)" />
        </div>

        <PageTransition className="login-form w-full max-w-[360px]">
          <form noValidate aria-labelledby={IDS.title} onSubmit={handleSubmit} data-ly-transparency="off">
            <LoginCard
              title={<span id={IDS.title}>登录</span>}
              subtitle={
                <span className="grid ly-body">
                  <span
                    className={cn(
                      "col-start-1 row-start-1 text-muted-foreground",
                      (message || showNotice) && "invisible",
                    )}
                  >
                    使用公司分配的账号登录
                  </span>
                  {message ? (
                    <span role="alert" className="col-start-1 row-start-1 text-destructive">
                      {message}
                    </span>
                  ) : showNotice ? (
                    <span role="status" className="col-start-1 row-start-1 text-brand-700">
                      {activeNotice}
                    </span>
                  ) : null}
                </span>
              }
              options={
                <Stack direction="row" justify="between" wrap gap="sm" className="w-full">
                  <Stack direction="row" gap="sm">
                    <Checkbox
                      id={IDS.remember}
                      checked={remember}
                      disabled={busy}
                      onCheckedChange={setRemember}
                    />
                    <Label
                      htmlFor={IDS.remember}
                      className="ly-body font-normal text-muted-foreground"
                    >
                      记住登录（7 天）
                    </Label>
                  </Stack>

                  {/*
                    F-94f：恢复立达式「忘记密码？ / 重置密码」入口。点击只在提示区给固定文案，
                    不发请求、不判断手机号是否存在；「修改密码」入口仍只在登录后右上角菜单。
                  */}
                  <Stack direction="row" gap="xs">
                    <span className="ly-body text-muted-foreground">忘记密码？</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setFailed(undefined)
                        setForgotNoticeVisible(true)
                      }}
                    >
                      重置密码
                    </Button>
                  </Stack>
                </Stack>
              }
              action={
                <Button
                  type="submit"
                  size="lg"
                  className="w-full"
                  disabled={demoPending}
                  loading={manualPending}
                  aria-label={manualPending ? "登录中…" : undefined}
                >
                  登录
                  <ArrowRight
                    aria-hidden="true"
                    className="cspms-action-arrow group-hover/button:translate-x-0.5"
                  />
                </Button>
              }
            >
              <FieldRow
                field="phone"
                id={IDS.phone}
                hintId={IDS.phoneHint}
                errorId={IDS.phoneError}
                error={errors.phone}
                icon={<Phone size={14} strokeWidth={1.6} aria-hidden="true" />}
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
                icon={<Lock size={14} strokeWidth={1.6} aria-hidden="true" />}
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
                    className="text-muted-foreground"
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
            </LoginCard>
          </form>
        </PageTransition>
        {LocalDemoLogin && window.location.pathname === "/login" && (
          <Suspense fallback={null}>
            <LocalDemoLogin busy={busy} setPending={setDemoPending} />
          </Suspense>
        )}
      </div>
    </Stage>
  )
}

export default LoginPage
