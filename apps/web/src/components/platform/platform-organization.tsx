import { Segmented, Select, Stack } from "@lanyun/ui"
import type { ReactNode } from "react"

import { ORGANIZATION_SECTIONS } from "@/app/page-config"
import { useCompactDetail } from "@/components/business/use-compact-detail"
import { navigateTo } from "@/components/shell/shell-state"

const levels = ORGANIZATION_SECTIONS.filter((item) => item.value.startsWith("authority/"))
const categories = [
  ...ORGANIZATION_SECTIONS.filter((item) => !item.value.startsWith("authority/") && item.value !== "users/stats"),
  { value: "authority", label: "主管部门" },
  { value: "users/stats", label: "用户统计" },
]

function visit(section: string) {
  if (section === "authority") section = "authority/province"
  navigateTo(section.startsWith("users") ? "/platform/" + section : "/platform/users/" + section)
}

export function PlatformOrganization({ section, children }: { section: string; children: ReactNode }) {
  const compact = useCompactDetail(true)
  const authority = section.startsWith("authority/")
  const current = authority ? "authority" : section

  return (
    <>
      <Stack className="cspms-page pb-0!" direction="row" gap="sm" wrap>
        {compact ? (
          <Select label="组织类型" options={categories} value={current} onChange={visit} />
        ) : (
          <Segmented role="tabs" label="用户与组织" items={categories} value={current} onChange={visit} />
        )}
        {authority && <Select label="部门级别" options={levels} value={section} onChange={visit} />}
      </Stack>
      {children}
    </>
  )
}
