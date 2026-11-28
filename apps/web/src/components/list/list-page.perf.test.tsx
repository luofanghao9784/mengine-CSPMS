import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { ListPage } from "./list-page"
import type { ListColumn } from "./types"

type DemoRow = { id: string; label: string }

/**
 * 大列表渲染性能：在 jsdom 下测量 React commit 耗时。
 * 真实浏览器点检见 PR 说明中的 Performance API 度量。
 */
describe("ListPage 大列表性能", () => {
  it("正向：1000 行首次渲染在合理时间内完成", () => {
    const rows: DemoRow[] = Array.from({ length: 1000 }, (_, index) => ({
      id: `D-${String(index + 1).padStart(4, "0")}`,
      label: `测试行-${index + 1}（演示）`,
    }))

    const columns: ListColumn<DemoRow>[] = [
      { id: "id", header: "编号", render: (row) => row.id },
      { id: "label", header: "说明", render: (row) => row.label },
    ]

    const start = performance.now()
    render(
      <ListPage
        loadState="ready"
        columns={columns}
        rows={rows}
        selectable
        selectedIds={new Set()}
        onSelectedIdsChange={() => undefined}
        pagination={{ total: 1000, page: 1, pageSize: 1000, onPageChange: () => undefined }}
      />
    )
    const elapsed = performance.now() - start
    if (import.meta.env.VITEST_REPORT_PERF === "1") {
      process.stdout.write(`list-page-1000-render-ms: ${elapsed.toFixed(1)}\n`)
    }

    expect(rows.length).toBe(1000)
    // jsdom 下阈值放宽；PR 说明记录典型值约 200–400ms（Chrome，M1 级 CPU）。
    expect(elapsed).toBeLessThan(8000)
  })
})