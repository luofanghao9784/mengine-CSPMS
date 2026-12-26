export type WorkerGender = "male" | "female"

export interface WorkerRow {
  onSite?: boolean
  previousProjects?: { projectName: string; enteredOn: string; leftOn: string }[]
  id: string
  name: string
  gender: WorkerGender | null
  hometown: string | null
  /** 进场时间，YYYY-MM-DD。 */
  entryTime: string | null
  /** 出场时间，YYYY-MM-DD；不得早于进场时间。 */
  screenTime: string | null
  /** 手机号脱敏后的值（前 3 后 4）。 */
  telMasked: string | null
  partyId: string | null
  partyName: string | null
  projectId: string | null
  projectName: string | null
  /** 工种；列表列名为「人员岗位」。 */
  position: string | null
  isMigrantWorker: boolean
  isUnpaidWages: boolean
  isSignAContract: boolean
  createdAt: string
}

export interface WorkersViewer {
  canManage: boolean
}

export interface WorkersList {
  items: WorkerRow[]
  total: number
  page: number
  pageSize: number
  viewer: WorkersViewer
}

export interface WorkersListParams {
  projectId?: string
  partyId?: string
  onSite?: boolean
  page: number
  pageSize: number
  name?: string
}

/** 新增/编辑提交体；编辑时 `tel` 省略表示保持原手机号不变。 */
export interface WorkerWriteInput {
  expectedProjectId?: string | null
  name: string
  gender: WorkerGender | null
  hometown: string | null
  entryTime: string | null
  screenTime: string | null
  tel?: string | null
  partyId: string | null
  projectId: string | null
  position: string | null
  isMigrantWorker: boolean
  isUnpaidWages: boolean
  isSignAContract: boolean
}

export type WorkersResult<T> = { ok: true; data: T } | { ok: false; error: { message: string } }

export interface WorkersApi {
  list(params: WorkersListParams): Promise<WorkersResult<WorkersList>>
  create(input: WorkerWriteInput): Promise<WorkersResult<WorkerRow>>
  update(workerId: string, input: Partial<WorkerWriteInput>): Promise<WorkersResult<WorkerRow>>
  remove(workerIds: readonly string[]): Promise<WorkersResult<{ deleted: number }>>
}