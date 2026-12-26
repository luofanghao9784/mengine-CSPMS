import { describe, expect, it } from "vitest"

import { normalizePath } from "@/components/shell/shell-state"

import { isValidProjectId, matchRoute, projectRootId } from "./routes"

describe("matchRoute", () => {
  it("根路径返回 root", () => {
    expect(matchRoute("/")).toEqual({ kind: "root" })
    expect(matchRoute("/")).toEqual(matchRoute(normalizePath("/")))
  })

  it("login 与尾斜杠", () => {
    expect(matchRoute("/login")).toEqual({ kind: "login" })
    expect(matchRoute("/login/")).toEqual({ kind: "login" })
    expect(matchRoute("/login/extra")).toEqual({ kind: "not-found" })
  })

  it("company 段提取与重定向", () => {
    expect(matchRoute("/company")).toEqual({ kind: "redirect", to: "/company/overview" })
    expect(matchRoute("/company/members")).toEqual({ kind: "company", section: "members" })
    expect(matchRoute("/company/unknown")).toEqual({ kind: "not-found" })
  })

  it("platform 段：/platform 与 /platform/home 重定向用户信息统计，未知子路径 404", () => {
    expect(matchRoute("/platform")).toEqual({ kind: "redirect", to: "/platform/home/users" })
    expect(matchRoute("/platform/")).toEqual({ kind: "redirect", to: "/platform/home/users" })
    expect(matchRoute("/platform/home")).toEqual({ kind: "redirect", to: "/platform/home/users" })
    expect(matchRoute("/platform/home/users")).toEqual({ kind: "platform", section: "home/users" })
    expect(matchRoute("/platform/company/accounts")).toEqual({ kind: "platform", section: "company/accounts" })
    expect(matchRoute("/platform/questions")).toEqual({ kind: "not-found" })
  })

  it("projects 列表与项目段", () => {
    expect(matchRoute("/projects")).toEqual({ kind: "projects-list" })
    expect(matchRoute("/projects/demo-pid-001")).toEqual({
      kind: "redirect",
      to: "/projects/demo-pid-001/home",
    })
    expect(matchRoute("/projects/demo-pid-001/records")).toEqual({
      kind: "project",
      pid: "demo-pid-001",
      section: "records",
    })
    expect(matchRoute("/projects/demo-pid-001/records/weekly")).toEqual({
      kind: "project",
      pid: "demo-pid-001",
      section: "records",
      page: "weekly",
    })
  })

  it("旧资料上传链接进入同一项目的资料归档，不接受多余路径", () => {
    expect(matchRoute("/projects/demo-pid-001/upload")).toEqual({
      kind: "redirect",
      to: "/projects/demo-pid-001/archive",
    })
    expect(matchRoute("/projects/demo-pid-001/upload/extra")).toEqual({ kind: "not-found" })
  })

  it("非法 pid 与多余路径段", () => {
    expect(matchRoute("/projects/x/records")).toEqual({ kind: "not-found" })
    expect(matchRoute("/projects/demo-pid-001/records/extra")).toEqual({ kind: "not-found" })
    expect(matchRoute("/projects/demo-pid-001/records/weekly/extra")).toEqual({ kind: "not-found" })
  })

  it("403 与未知顶级路径", () => {
    expect(matchRoute("/403")).toEqual({ kind: "forbidden" })
    expect(matchRoute("/nope")).toEqual({ kind: "not-found" })
  })
})

describe("projectRootId", () => {
  it("只识别无 section 的合法项目根", () => {
    expect(projectRootId("/projects/demo-pid-001")).toBe("demo-pid-001")
    expect(projectRootId("/projects/demo-pid-001/")).toBe("demo-pid-001")
    expect(projectRootId("/projects/demo-pid-001/home")).toBeNull()
    expect(projectRootId("/projects")).toBeNull()
    expect(projectRootId("/projects/x")).toBeNull()
  })
})

describe("isValidProjectId", () => {
  it("演示 pid 合法", () => {
    expect(isValidProjectId("demo-pid-001")).toBe(true)
  })

  it("过短或非法字符", () => {
    expect(isValidProjectId("ab")).toBe(false)
    expect(isValidProjectId("UPPER")).toBe(false)
  })
})