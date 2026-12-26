import { Select } from "@lanyun/ui"
import { useEffect, useState } from "react"
import { defaultArchiveApi } from "@/components/archive/archive-api"
import { formatArchiveDateTime } from "@/components/archive/archive-page"
import type { ArchiveFileItem } from "@/components/archive/types"

interface ContractFileSelectProps {
  id: string
  projectId: string
  value: string
  readOnly?: boolean
  onChange: (fileId: string) => void
}

export function ContractFileSelect({ id, projectId, value, readOnly, onChange }: ContractFileSelectProps) {
  const [contracts, setContracts] = useState<ArchiveFileItem[]>([])
  const [contractError, setContractError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    setContracts([])
    setContractError("")
    async function loadContracts() {
      const options: ArchiveFileItem[] = []
      for (let page = 1; ; page++) {
        const result = await defaultArchiveApi.listFiles({
          projectId, folder: "f17", page, pageSize: 50, signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (!result.ok) {
          setContractError(result.error.message)
          return
        }
        options.push(...result.data.items.filter((item) => ["internal", "public"].includes(item.publication)))
        if (!result.data.items.length || page * 50 >= result.data.total) break
      }
      setContracts(options)
    }
    void loadContracts()
    return () => controller.abort()
  }, [projectId])

  return (
    <div className="space-y-1">
      <Select
        id={id}
        inline
        variant="field"
        value={value}
        disabled={readOnly}
        onChange={onChange}
        options={[
          { value: "", label: "未关联合同（仅计算本条）" },
          ...(value && !contracts.some(file => file.id === value)
            ? [{ value, label: "原合同暂不可用" }] : []),
          ...contracts.map(file => ({
            value: file.id,
            label: file.fileName + " · " + formatArchiveDateTime(file.uploadedAt, true),
          })),
        ]}
      />
      <p className="ly-footnote text-muted-foreground">{contractError || "选择项目合同目录中的文件，按同一合同跨期累计。"}</p>
    </div>
  )
}
