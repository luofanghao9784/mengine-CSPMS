import { beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "./errors"
import {
  bindProjectAccessFetcher,
  clearProjectCache,
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "./project-access-cache"
import type { ProjectAccessBody } from "./types"

const PID_A = "测试-项目-A"
const PID_B = "测试-项目-B"

const bodyA: ProjectAccessBody = {
  projectId: PID_A,
  tenantId: "测试-租户-01",
  via: "member",
  role: "chief",
  position: "总监（演示）",
  permissions: ["project.home.view"],
}

const bodyB: ProjectAccessBody = {
  ...bodyA,
  projectId: PID_B,
  role: "inspector",
  permissions: ["project.record.view"],
}

describe("project-access-cache", () => {
  beforeEach(() => {
    clearProjectCache()
    bindProjectAccessFetcher(vi.fn())
  })

  it("两个 pid 并行请求互不覆盖", async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(async (pid: string) => {
        if (pid === PID_A) return bodyA
        if (pid === PID_B) return bodyB
        throw new Error("未知项目")
      })
    bindProjectAccessFetcher(fetcher)

    await Promise.all([ensureProjectAccessLoaded(PID_A), ensureProjectAccessLoaded(PID_B)])

    expect(getProjectAccessCache(PID_A)).toEqual({ status: "ready", data: bodyA })
    expect(getProjectAccessCache(PID_B)).toEqual({ status: "ready", data: bodyB })
  })

  it("clearProjectCache(pid) 只清指定项", async () => {
    const fetcher = vi.fn(async (pid: string) => (pid === PID_A ? bodyA : bodyB))
    bindProjectAccessFetcher(fetcher)

    await Promise.all([ensureProjectAccessLoaded(PID_A), ensureProjectAccessLoaded(PID_B)])
    clearProjectCache(PID_A)

    expect(getProjectAccessCache(PID_A)).toBeUndefined()
    expect(getProjectAccessCache(PID_B)).toEqual({ status: "ready", data: bodyB })
  })

  it("清空后旧请求结果不得回写缓存", async () => {
    const staleBody: ProjectAccessBody = { ...bodyA, role: "stale" }
    let resolveSlow!: (value: ProjectAccessBody) => void
    const slow = new Promise<ProjectAccessBody>((resolve) => {
      resolveSlow = resolve
    })
    const fetcher = vi.fn().mockReturnValueOnce(slow)
    bindProjectAccessFetcher(fetcher)

    const pending = ensureProjectAccessLoaded(PID_A)
    clearProjectCache(PID_A)
    resolveSlow(staleBody)
    await pending

    expect(getProjectAccessCache(PID_A)).toBeUndefined()
  })

  it("正向：拉取失败写入后端 UNAUTHENTICATED 业务码", async () => {
    const fetcher = vi.fn().mockRejectedValue(
      new ApiError("未授权", { code: "UNAUTHENTICATED", status: 401, requestId: "req-cache-401" }),
    )
    bindProjectAccessFetcher(fetcher)

    await ensureProjectAccessLoaded(PID_A)

    expect(getProjectAccessCache(PID_A)).toEqual({ status: "error", code: "UNAUTHENTICATED" })
  })

  it("正向：role/position 为 null 的 access 体可缓存", async () => {
    const nullBody: ProjectAccessBody = {
      ...bodyA,
      role: null,
      position: null,
    }
    bindProjectAccessFetcher(vi.fn().mockResolvedValue(nullBody))

    await ensureProjectAccessLoaded(PID_A)

    expect(getProjectAccessCache(PID_A)).toEqual({ status: "ready", data: nullBody })
    expect(nullBody.role).toBeNull()
    expect(nullBody.position).toBeNull()
  })
})