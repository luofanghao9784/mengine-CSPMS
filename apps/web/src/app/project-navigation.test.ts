import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  bindProjectAccessFetcher,
  clearProjectCache,
} from "@/lib/api/project-access-cache"

import {
  firstReadableProjectPath,
  navigateToProjectEntry,
  resolveProjectEntry,
} from "./project-navigation"

const PID = "demo-pid-readable"

describe("firstReadableProjectPath", () => {
  it("只开首页：返回项目首页", () => {
    expect(firstReadableProjectPath(PID, new Set(["project.home.view"]))).toBe(
      `/projects/${PID}/home`,
    )
  })

  it("只开资料归档：返回资料归档", () => {
    expect(firstReadableProjectPath(PID, new Set(["project.archive.view"]))).toBe(
      `/projects/${PID}/archive`,
    )
  })

  it("只开事件提醒：返回事件提醒", () => {
    expect(firstReadableProjectPath(PID, new Set(["project.event.view"]))).toBe(
      `/projects/${PID}/events`,
    )
  })

  it("首页、归档、事件三者都有：按侧栏顺序仍回首页", () => {
    expect(
      firstReadableProjectPath(
        PID,
        new Set(["project.home.view", "project.archive.view", "project.event.view"]),
      ),
    ).toBe(`/projects/${PID}/home`)
  })

  it("都无：返回 null", () => {
    expect(firstReadableProjectPath(PID, new Set())).toBeNull()
    expect(firstReadableProjectPath(PID, new Set(["unknown.permission"]))).toBeNull()
  })

  it("员工式多权限且没有首页权：按侧栏顺序落到每日记录", () => {
    expect(
      firstReadableProjectPath(
        PID,
        new Set([
          "project.record.view",
          "project.hazard.view",
          "project.event.view",
          "project.archive.view",
          "project.search.use",
          "project.ledger.view",
          "project.standard.view",
        ]),
      ),
    ).toBe(`/projects/${PID}/records`)
  })

  it("侧栏顺序：事件先于归档，归档先于查询", () => {
    expect(
      firstReadableProjectPath(PID, new Set(["project.event.view", "project.archive.view"])),
    ).toBe(`/projects/${PID}/events`)
    expect(
      firstReadableProjectPath(PID, new Set(["project.search.use", "project.archive.view"])),
    ).toBe(`/projects/${PID}/archive`)
  })
})

describe("resolveProjectEntry / navigateToProjectEntry 走 access 缓存", () => {
  beforeEach(() => {
    clearProjectCache()
    window.history.pushState({}, "", "/projects")
  })

  afterEach(() => {
    clearProjectCache()
    vi.unstubAllGlobals()
  })

  it("缓存未加载时拉取一次并按归档落点，不误跳首页", async () => {
    const fetcher = vi.fn(async (projectId: string) => ({
      projectId,
      tenantId: "demo-tenant-01",
      via: "member",
      role: null,
      position: null,
      permissions: ["project.archive.view"],
    }))
    bindProjectAccessFetcher(fetcher)

    const outcome = await navigateToProjectEntry(PID, "/projects")
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(outcome).toEqual({ kind: "ready", path: `/projects/${PID}/archive` })
    expect(window.location.pathname).toBe(`/projects/${PID}/archive`)
    expect(window.location.pathname).not.toBe(`/projects/${PID}/home`)
  })

  it("有项目但无任何可读菜单：返回 empty 且不导航、不重复拉取", async () => {
    const fetcher = vi.fn(async (projectId: string) => ({
      projectId,
      tenantId: "demo-tenant-01",
      via: "member",
      role: null,
      position: null,
      permissions: [],
    }))
    bindProjectAccessFetcher(fetcher)

    expect(await resolveProjectEntry(PID)).toEqual({ kind: "empty" })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe("/projects")

    expect(await navigateToProjectEntry(PID, "/projects")).toEqual({ kind: "empty" })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe("/projects")
  })

  it("缓存加载失败：返回 failed，不跳首页也不重试", async () => {
    const fetcher = vi.fn(async () => {
      throw Object.assign(new Error("测试-加载失败"), { code: "INTERNAL_ERROR" })
    })
    bindProjectAccessFetcher(fetcher)

    expect(await navigateToProjectEntry(PID, "/projects")).toEqual({ kind: "failed" })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe("/projects")
  })
})