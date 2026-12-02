import { describe, expect, it, vi } from "vitest"

import { ApiError } from "@/lib/api/errors"
import {
  bindProjectAccessFetcher,
  clearProjectCache,
  ensureProjectAccessLoaded,
  getProjectAccessCache,
} from "@/lib/api/project-access-cache"
import type { MeSuccessBody, ProjectAccessBody } from "@/lib/api/types"
import type { SessionContextValue } from "@/lib/session/types"

import { createSessionAccessSource } from "./create-session-access-source"
import { hasAnyCompanyRole } from "./workspace-data"

const PID = "测试-项目-null"

const authenticatedSession: SessionContextValue = {
  state: {
    status: "authenticated",
    me: {
      user: { id: "u-01", displayName: "演示（演示）", phoneMasked: "000****0000", isPlatformAdmin: false },
      tenants: [],
      projects: [
        {
          projectId: PID,
          tenantId: "t-01",
          code: "P-01",
          name: "项目（演示）",
          status: "in_progress",
          via: "member",
          role: null,
          position: null,
        },
      ],
      landing: { path: `/projects/${PID}/home` },
    } satisfies MeSuccessBody,
  },
  rememberPersistHint: null,
  clearRememberPersistHint: () => {},
  currentTenant: null,
  setCurrentTenantId: () => {},
  login: vi.fn(),
  logout: vi.fn(),
  refreshMe: vi.fn(),
}

describe("createSessionAccessSource", () => {
  it("正向：项目 access 缓存 UNAUTHENTICATED 映射为 forbidden", async () => {
    clearProjectCache()
    const err = new ApiError("未授权", {
      code: "UNAUTHENTICATED",
      status: 401,
      requestId: "req-pa-401",
    })
    bindProjectAccessFetcher(vi.fn().mockRejectedValue(err))

    await ensureProjectAccessLoaded(PID)
    expect(getProjectAccessCache(PID)).toEqual({ status: "error", code: "UNAUTHENTICATED" })

    const source = createSessionAccessSource(authenticatedSession, () => {}, {
      onLoginSuccess: () => {},
    })
    expect(source.projectPermissions(PID)).toBe("forbidden")
  })

  it("正向：ProjectAccessBody role/position 为 null 时仍按 permissions 授权", async () => {
    clearProjectCache()
    const body: ProjectAccessBody = {
      projectId: PID,
      tenantId: "t-01",
      via: "member",
      role: null,
      position: null,
      permissions: ["project.home.view", "project.record.view"],
    }
    bindProjectAccessFetcher(vi.fn().mockResolvedValue(body))
    await ensureProjectAccessLoaded(PID)

    const source = createSessionAccessSource(authenticatedSession, () => {}, {
      onLoginSuccess: () => {},
    })
    const permissions = source.projectPermissions(PID)
    expect(permissions).not.toBe("forbidden")
    expect(permissions).not.toBe("loading")
    if (!(permissions instanceof Set)) {
      throw new Error("期望权限集合")
    }
    expect(permissions.has("project.home.view")).toBe(true)
    expect(permissions.has("project.record.view")).toBe(true)
  })

  it("正向：workspace 字段映射 /auth/me 租户与项目列表", () => {
    const session: SessionContextValue = {
      ...authenticatedSession,
      state: {
        status: "authenticated",
        me: {
          user: { id: "u-02", displayName: "演示（演示）", phoneMasked: "000****0002", isPlatformAdmin: false },
          tenants: [
            {
              tenantId: "t-02",
              tenantName: "公司（演示）",
              kind: "staff",
              role: "company_admin",
              isOwner: false,
              permissions: ["company.overview.view"],
            },
          ],
          projects: authenticatedSession.state.status === "authenticated"
            ? authenticatedSession.state.me.projects
            : [],
          landing: { path: "/company/overview" },
        },
      },
      currentTenant:
        authenticatedSession.state.status === "authenticated"
          ? {
              tenantId: "t-02",
              tenantName: "公司（演示）",
              kind: "staff",
              role: "company_admin",
              isOwner: false,
              permissions: ["company.overview.view"],
            }
          : null,
    }
    const source = createSessionAccessSource(session, () => {}, { onLoginSuccess: () => {} })
    expect(source.workspace?.currentTenantId).toBe("t-02")
    expect(source.workspace?.primaryStaffTenantId).toBe("t-02")
    expect(source.workspace?.hasCompanyRole).toBe(hasAnyCompanyRole(session.state.status === "authenticated" ? session.state.me.tenants : []))
    expect(source.workspace?.projects).toHaveLength(1)
  })

  it("反向：FORBIDDEN 与 UNAUTHENTICATED 均不得暴露权限集合", async () => {
    clearProjectCache()
    for (const code of ["FORBIDDEN", "UNAUTHENTICATED"] as const) {
      clearProjectCache()
      bindProjectAccessFetcher(
        vi.fn().mockRejectedValue(
          new ApiError("拒绝", { code, status: code === "FORBIDDEN" ? 403 : 401, requestId: `req-${code}` }),
        ),
      )
      await ensureProjectAccessLoaded(PID)
      const source = createSessionAccessSource(authenticatedSession, () => {}, {
        onLoginSuccess: () => {},
      })
      expect(source.projectPermissions(PID)).toBe("forbidden")
    }
  })

  it("平台管理员：isPlatformAdmin 与 /platform/home/users 落点来自 /auth/me", () => {
    const session: SessionContextValue = {
      ...authenticatedSession,
      state: {
        status: "authenticated",
        me: {
          user: {
            id: "u-platform",
            displayName: "测试-平台管理员（演示）",
            phoneMasked: "100****1999",
            isPlatformAdmin: true,
          },
          tenants: [],
          projects: [],
          landing: { path: "/platform/home/users" },
        },
      },
      currentTenant: null,
    }
    const source = createSessionAccessSource(session, () => {}, { onLoginSuccess: () => {} })
    expect(source.isPlatformAdmin).toBe(true)
    expect(source.landingPath).toBe("/platform/home/users")
  })
})