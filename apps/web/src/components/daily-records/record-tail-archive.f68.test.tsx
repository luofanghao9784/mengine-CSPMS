import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import {
  RecordTailUploadsSection,
  RecordTailUploadsView,
  createEmptyRecordTailDraft,
} from "./record-tail-uploads"
import type { NoticeContactFormImage } from "./types"

const ARCHIVED_FILE: NoticeContactFormImage = {
  id: "att-file-1",
  fileName: "演示见证取样文件（测试）.pdf",
  sizeBytes: 12,
  createdAt: "2026-03-01T02:00:00.000Z",
  archiveFolderName: "记录类 / 见证取样资料 / 见证取样和见证送检记录及资料",
}

describe("F-68 记录详情已归档提示", () => {
  it("只读详情在已归档文件旁显示目录名", () => {
    render(<RecordTailUploadsView files={[ARCHIVED_FILE]} />)
    expect(
      screen.getByText("已归档：记录类 / 见证取样资料 / 见证取样和见证送检记录及资料"),
    ).toBeInTheDocument()
  })

  it("表单编辑态不显示已归档提示", () => {
    render(
      <RecordTailUploadsSection
        draft={{ ...createEmptyRecordTailDraft(), files: [{ ...ARCHIVED_FILE, staged: false }] }}
        onChange={() => undefined}
        disabled={false}
      />,
    )
    expect(screen.queryByText(/已归档：/u)).not.toBeInTheDocument()
  })
})