import { ActionMenu } from "@/components/business/action-menu"
import { Grid } from "@lanyun/ui"
import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { useEffect, useMemo, useState } from "react"
import { listAllCompanyProjectOptions, formatCompanyProjectOption, type CompanyProjectOption } from "@/lib/api/company-project-options"
import { Plus } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  OptionSelect,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { ApiResult } from "@/lib/api/client"
import { ApiError } from "@/lib/api/errors"
import type { NetworkError } from "@/lib/api/errors"
import {
  PROJECT_STAFF_POSITIONS,
  PROJECT_STAFF_POSITION_LABELS,
  type ChiefCandidate,
  type ProjectStaffMember,
  type ProjectStaffPosition,
} from "@/lib/api/company-projects"

function AssignmentImpact({ member }: { member: ProjectStaffMember | null }) {
  const impact = member?.teamImpact
  if (!impact) return null
  return (
    <span className="mt-2 block font-medium text-foreground">
      原项目将空出 {impact.lead} 项主责，移除 {impact.assist} 项协作。重新派入需重新安排分工。
    </span>
  )
}

export type ProjectStaffApi = {
  listProjectStaff: (
    projectId: string,
  ) => Promise<ApiResult<{ staff: ProjectStaffMember[] }>>
  addProjectStaffMember: (
    projectId: string,
    input: { tenantMemberId: string; position: ProjectStaffPosition },
  ) => Promise<ApiResult<ProjectStaffMember>>
  updateProjectStaffPosition: (
    projectId: string,
    projectMemberId: string,
    input: { position: ProjectStaffPosition; destinationProjectId?: string },
  ) => Promise<ApiResult<ProjectStaffMember>>
  removeProjectStaffMember: (
    projectId: string,
    projectMemberId: string,
  ) => Promise<ApiResult<undefined>>
}

export type ProjectStaffDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: {
    readonly id: string
    readonly name: string
    /** 当前在册总监也要从「待添加人员」中排除。 */
    readonly chiefSupervisor?: { readonly memberId: string } | null
  } | null
  candidates: readonly ChiefCandidate[]
  /** 已结束项目只读展示：不渲染添加、改岗与移出控件。 */
  readOnly?: boolean
  /** 添加或移出普通人员成功后通知父页重新拉取项目列表（人数口径以接口为准）。 */
  onMembershipChange?: () => void
  api: ProjectStaffApi
}

const STAFF_ERROR_MESSAGES: Record<string, string> = {
  PROJECT_STAFF_ALREADY_EXISTS: "该成员已在本项目在册",
  PROJECT_NOT_EDITABLE: "已结束项目不可编辑",
  PROJECT_STAFF_INVALID: "普通人员必须是本公司在职内部员工",
  PROJECT_STAFF_TARGET_NOT_ALLOWED: "总监与外部单位成员不能经普通人员接口调整",
  PROJECT_NOT_FOUND: "项目不存在",
  NOT_FOUND: "项目成员不存在",
  FORBIDDEN: "无权维护项目普通人员",
  UNAUTHENTICATED: "未登录或登录已过期，请重新登录",
  DATABASE_UNAVAILABLE: "数据库不可用，请稍后重试",
}

/** 接口错误优先映射成与后端一致的中文口径，未覆盖的码沿用接口 message。 */
export function projectStaffErrorMessage(error: ApiError | NetworkError): string {
  if (error instanceof ApiError) {
    const mapped = STAFF_ERROR_MESSAGES[error.code]
    if (mapped !== undefined) return mapped
  }
  return error.message.length > 0 ? error.message : "操作失败，请稍后重试"
}

type LoadState = "loading" | "ready" | "empty" | "error"

/**
 * 项目普通人员维护弹窗（专业监理工程师 / 安全监理工程师 / 监理员）。
 * 只对接已上线的 staff 接口；总监仍由项目编辑的 `chiefMemberId` 维护。
 */
export function ProjectStaffDialog({
  open,
  onOpenChange,
  project,
  candidates,
  readOnly = false,
  onMembershipChange,
  api,
}: ProjectStaffDialogProps) {
  const projectId = project?.id ?? null
  const [staff, setStaff] = useState<ProjectStaffMember[]>([])
  const [loadState, setLoadState] = useState<LoadState>("loading")
  const [loadError, setLoadError] = useState<string | undefined>()
  const [reloadKey, setReloadKey] = useState(0)
  const [candidateId, setCandidateId] = useState<string | null>(null)
  const [position, setPosition] = useState<ProjectStaffPosition | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [moving, setMoving] = useState<ProjectStaffMember | null>(null)
  const movingId = moving?.id
  const [destination, setDestination] = useState("")
  const [targets, setTargets] = useState<readonly CompanyProjectOption[]>()
  const [moveError, setMoveError] = useState("")
  useEffect(() => {
    if (!movingId || !open) return
    let current = true
    setTargets(undefined)
    setMoveError("")
    setDestination("")
    void listAllCompanyProjectOptions(true).then((result) => {
      if (!current) return
      if (result.ok) setTargets(result.data.filter((item) => item.id !== projectId))
      else setMoveError(result.error.message)
    })
    return () => { current = false }
  }, [movingId, open, projectId])

  const [pendingRemove, setPendingRemove] = useState<ProjectStaffMember | null>(null)

  useEffect(() => {
    if (!open || projectId === null) return
    let active = true
    setLoadState("loading")
    setLoadError(undefined)
    setActionError(undefined)
    setNotice(undefined)
    setCandidateId(null)
    setPosition(null)
    setPendingRemove(null)
    setMoving(null)
    void api.listProjectStaff(projectId).then((result) => {
      if (!active) return
      if (!result.ok) {
        setStaff([])
        setLoadError(projectStaffErrorMessage(result.error))
        setLoadState("error")
        return
      }
      setStaff([...result.data.staff])
      setLoadState(result.data.staff.length === 0 ? "empty" : "ready")
    })
    return () => {
      active = false
    }
  }, [api, open, projectId, reloadKey])

  const chiefMemberId = project?.chiefSupervisor?.memberId ?? null
  const registeredMemberIds = useMemo(() => {
    const ids = new Set(staff.map((member) => member.tenantMemberId))
    if (chiefMemberId !== null && chiefMemberId.length > 0) {
      ids.add(chiefMemberId)
    }
    return ids
  }, [chiefMemberId, staff])
  /** 只排除已在册人员；同一岗位允许任意多人。 */
  const availableCandidates = useMemo(
    () => candidates.filter((candidate) => !registeredMemberIds.has(candidate.id)),
    [candidates, registeredMemberIds],
  )
  const candidateItems = useMemo(
    () =>
      availableCandidates.map((candidate) => ({
        value: candidate.id,
        label: candidate.displayName,
      })),
    [availableCandidates],
  )
  const positionItems = useMemo(
    () =>
      PROJECT_STAFF_POSITIONS.map((value) => ({
        value,
        label: PROJECT_STAFF_POSITION_LABELS[value],
      })),
    [],
  )

  const staffForm = useFormDismiss({
    open,
    dirty: candidateId !== null || position !== null,
    busy,
    onClose: () => onOpenChange(false),
  })
  const moveForm = useFormDismiss({
    open: open && moving !== null,
    dirty: destination !== "" || moving?.position !== staff.find((member) => member.id === movingId)?.position,
    busy,
    onClose: () => setMoving(null),
  })

  const runAdd = async () => {
    if (projectId === null || candidateId === null || position === null) {
      setActionError("请选择待添加人员与岗位")
      return
    }
    setBusy(true)
    setActionError(undefined)
    setNotice(undefined)
    try {
      const result = await api.addProjectStaffMember(projectId, {
        tenantMemberId: candidateId,
        position,
      })
      if (!result.ok) {
        setActionError(projectStaffErrorMessage(result.error))
        return
      }
      setStaff((current) => [...current, result.data])
      setLoadState("ready")
      setCandidateId(null)
      setPosition(null)
      setNotice(`已添加「${result.data.name}」`)
      onMembershipChange?.()
    } finally {
      setBusy(false)
    }
  }

  const runPositionChange = async (member: ProjectStaffMember, next: ProjectStaffPosition) => {
    if (projectId === null || member.position === next) return
    setBusy(true)
    setActionError(undefined)
    setNotice(undefined)
    try {
      const result = await api.updateProjectStaffPosition(projectId, member.id, { position: next })
      if (!result.ok) {
        setActionError(projectStaffErrorMessage(result.error))
        return
      }
      setStaff((current) =>
        current.map((item) => (item.id === result.data.id ? result.data : item)),
      )
      setNotice(`已将「${result.data.name}」调整为${PROJECT_STAFF_POSITION_LABELS[result.data.position]}`)
    } finally {
      setBusy(false)
    }
  }

  const transfer = async () => {
    const target = targets?.find((item) => item.id === destination)
    if (!projectId || !moving || !target || busy) return
    setBusy(true)
    setMoveError("")
    try {
      const result = await api.updateProjectStaffPosition(projectId, moving.id, {
        position: moving.position,
        destinationProjectId: target.id,
      })
      if (!result.ok) {
        setMoveError(result.error instanceof ApiError && result.error.code === "PROJECT_STAFF_ALREADY_EXISTS"
          ? "该成员已在目标项目任职，原项目人员未变更"
          : projectStaffErrorMessage(result.error))
        return
      }
      setMoving(null)
      setActionError(undefined)
      setNotice(`已将「${moving.name}」调至「${target.name}」`)
      setStaff((current) => current.filter((item) => item.id !== moving.id))
      if (staff.length === 1) setLoadState("empty")
      onMembershipChange?.()
    } finally {
      setBusy(false)
    }
  }

  const runRemove = async () => {
    const target = pendingRemove
    if (projectId === null || target === null) return
    setBusy(true)
    setActionError(undefined)
    setNotice(undefined)
    try {
      const result = await api.removeProjectStaffMember(projectId, target.id)
      if (!result.ok) {
        setActionError(projectStaffErrorMessage(result.error))
        setPendingRemove(null)
        return
      }
      setStaff((current) => current.filter((item) => item.id !== target.id))
      setLoadState((current) => (staff.length <= 1 && current !== "error" ? "empty" : current))
      setPendingRemove(null)
      setNotice(`已将「${target.name}」移出本项目`)
      onMembershipChange?.()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { if (!next) staffForm.requestClose() }}>
        <DialogContent kind="large-form">
          <DialogHeader>
            <DialogTitle>普通人员维护</DialogTitle>
            <DialogDescription>
              {project?.name ?? "项目"} · 维护专业监理工程师、安全监理工程师与监理员；总监请在项目编辑中设置。
            </DialogDescription>
          </DialogHeader>

          <div
            data-testid="project-staff-scroll"
            className="max-h-[min(60vh,28rem)] space-y-4 overflow-y-auto pr-1"
          >
            {actionError ? (
              <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 ly-body text-destructive">
                {actionError}
              </p>
            ) : null}
            {notice ? (
              <p role="status" className="rounded-lg bg-tone-emerald-bg px-3 py-2 ly-body text-tone-emerald-fg">
                {notice}
              </p>
            ) : null}

            {loadState === "loading" ? (
              <p className="ly-body text-muted-foreground">正在加载在册人员…</p>
            ) : null}

            {loadState === "error" ? (
              <div className="space-y-2">
                <p role="alert" className="ly-body text-destructive">
                  {loadError ?? "在册人员加载失败"}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setReloadKey((value) => value + 1)}
                >
                  重试
                </Button>
              </div>
            ) : null}

            {loadState === "empty" && staff.length === 0 ? (
              <p className="ly-body text-muted-foreground">暂无在册普通人员。</p>
            ) : null}

            {staff.length > 0 ? (
              <ul className="space-y-2">
                {staff.map((member) => (
                  <li
                    key={member.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2"
                  >
                    <span className="ly-body font-medium">{member.name}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      {readOnly ? (
                        <span className="ly-body text-muted-foreground">
                          {PROJECT_STAFF_POSITION_LABELS[member.position]}
                        </span>
                      ) : (
                        <>
                          <Select<ProjectStaffPosition>
                            value={member.position}
                            items={positionItems}
                            disabled={busy}
                            onValueChange={(value) => {
                              if (value !== null) void runPositionChange(member, value)
                            }}
                          >
                            <SelectTrigger
                              size="sm"
                              className="w-40"
                              aria-label={`${member.name} 的岗位`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent alignItemWithTrigger={false}>
                              {positionItems.map((option) => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <ActionMenu>
                            <Button size="sm" variant="outline" disabled={busy}
                              aria-label={`调动 ${member.name}`} onClick={() => setMoving(member)}>
                              调动
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={busy}
                              aria-label={`移出 ${member.name}`}
                              onClick={() => setPendingRemove(member)}
                            >
                              移出
                            </Button>
                          </ActionMenu>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}

            {readOnly ? (
              <p className="ly-body text-muted-foreground">项目已结束，普通人员只能查看，不能调整。</p>
            ) : (
              <fieldset className="cspms-form-section space-y-2">
                <legend className="px-1 ly-body font-medium">添加人员</legend>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-40 flex-1 space-y-1">
                    <Label htmlFor="staff-candidate">待添加人员</Label>
                    <Select<string>
                      value={candidateId}
                      items={candidateItems}
                      disabled={busy || availableCandidates.length === 0}
                      onValueChange={(value) => setCandidateId(value)}
                    >
                      <SelectTrigger
                        id="staff-candidate"
                        className="w-full"
                        aria-label="待添加人员"
                      >
                        <SelectValue placeholder="请选择人员" />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        {candidateItems.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="min-w-40 flex-1 space-y-1">
                    <Label htmlFor="staff-position">岗位</Label>
                    <Select<ProjectStaffPosition>
                      value={position}
                      items={positionItems}
                      disabled={busy}
                      onValueChange={(value) => setPosition(value)}
                    >
                      <SelectTrigger id="staff-position" className="w-full" aria-label="岗位">
                        <SelectValue placeholder="请选择岗位" />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger={false}>
                        {positionItems.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    size="sm"
                    disabled={busy || candidateId === null || position === null}
                    onClick={() => void runAdd()}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    添加人员
                  </Button>
                </div>
                {availableCandidates.length === 0 ? (
                  <p className="ly-footnote text-muted-foreground">暂无可添加的本公司在职内部员工。</p>
                ) : null}
              </fieldset>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={staffForm.requestClose}>
              关闭
            </Button>
          </DialogFooter>
          {staffForm.discardDialog}
        </DialogContent>
      </Dialog>

      <Dialog open={open && moving !== null} onOpenChange={(next) => { if (!next) moveForm.requestClose() }}>
        <DialogContent kind="form">
          <DialogHeader>
            <DialogTitle>跨项目调动</DialogTitle>
            <DialogDescription>
              将「{moving?.name}」从「{project?.name}」调出，原项目权限随调动结束。需要兼任时请在目标项目直接添加人员。
              <AssignmentImpact member={moving} />
            </DialogDescription>
          </DialogHeader>
          <Grid min={212} className="cspms-field-grid cspms-form-section">
            <label className="grid gap-1 ly-body">
              调入项目
              <OptionSelect
                className="w-full" aria-label="调入项目"
                value={destination} disabled={busy || !targets?.length}
                onValueChange={(value) => { setDestination(value); setMoveError("") }}
                options={[
                  { value: "", label: targets?.length === 0 ? "暂无可调入的项目" : "请选择项目" },
                  ...(targets ?? []).map((item) => ({ value: item.id, label: formatCompanyProjectOption(item) })),
                ]}
              />
            </label>
            <label className="grid gap-1 ly-body">
              调入岗位
              <OptionSelect
                className="w-full" aria-label="调入岗位" disabled={busy}
                value={moving?.position ?? ""} options={positionItems}
                onValueChange={(value) => {
                  const next = positionItems.find((item) => item.value === value)
                  if (moving && next) setMoving({ ...moving, position: next.value })
                }}
              />
            </label>
          </Grid>
          {moveError && <p role="alert" className="ly-body text-destructive">{moveError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={moveForm.requestClose}>取消</Button>
            <Button disabled={busy || !destination} onClick={() => void transfer()}>确认调动</Button>
          </DialogFooter>
          {moveForm.discardDialog}
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingRemove !== null}
        onOpenChange={(next) => {
          if (!next) setPendingRemove(null)
        }}
      >
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>从本项目移出人员？</DialogTitle>
            <DialogDescription>
              确认将「{pendingRemove?.name ?? ""}」移出本项目的普通人员名单？仅移出本项目，不删除公司账号。需要时可重新添加。
              <AssignmentImpact member={pendingRemove} />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPendingRemove(null)}>
              取消
            </Button>
            <Button variant="default" disabled={busy} onClick={() => void runRemove()}>
              确认移出
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
