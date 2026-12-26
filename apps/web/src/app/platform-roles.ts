export const platformRoles = {
  admin: "超级管理员",
  operations: "客户运营",
  billing: "收费管理",
  knowledge: "知识运营",
  maintenance: "技术运维",
}

export type PlatformRole = keyof typeof platformRoles

export function platformRoleOf(me: object): PlatformRole | undefined {
  if (!("platformRole" in me)) return undefined
  const role = me.platformRole
  return typeof role === "string" && Object.hasOwn(platformRoles, role) ? role as PlatformRole : undefined
}

export function canViewPlatform(role: PlatformRole | undefined, section: string, customerId?: string) {
  if (section === "home/users" && role) return true
  switch (role) {
    case "operations": return section === "company/accounts" && Boolean(customerId)
    case "billing": return section === "home/prices" || section === "projects"
    case "knowledge": return section === "knowledge"
    case "maintenance": return section === "system"
    case "admin": return true
    default: return section !== "system"
  }
}
