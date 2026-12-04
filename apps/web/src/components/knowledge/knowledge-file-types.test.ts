import { describe, expect, it } from "vitest"

import {
  KNOWLEDGE_ACCEPT_ATTRIBUTE,
  KNOWLEDGE_ALLOWED_EXTENSIONS,
  KNOWLEDGE_ALLOWED_MESSAGE,
  validateKnowledgeFile,
} from "./knowledge-file-types"

function makeFile(name: string, content = "演示（测试）"): File {
  return new File([content], name, { type: "application/octet-stream" })
}

describe("F-98b 知识库前端上传类型", () => {
  it("accept 覆盖新增 Office、图片、txt、CAD，不含 svg/exe 等脚本或可执行后缀", () => {
    for (const extension of KNOWLEDGE_ALLOWED_EXTENSIONS) {
      expect(KNOWLEDGE_ACCEPT_ATTRIBUTE).toContain(`.${extension}`)
    }
    expect(KNOWLEDGE_ACCEPT_ATTRIBUTE).toContain(".jpeg")
    for (const extension of ["svg", "exe", "js", "html", "sh", "bat", "ps1"]) {
      expect(KNOWLEDGE_ACCEPT_ATTRIBUTE).not.toContain(`.${extension}`)
    }
  })

  it("白名单内扩展名通过，jpeg 仍按 jpg 接受", () => {
    for (const extension of KNOWLEDGE_ALLOWED_EXTENSIONS) {
      expect(
        validateKnowledgeFile(makeFile(`演示-知识文件（测试）.${extension}`)),
        extension,
      ).toBeUndefined()
    }
    expect(validateKnowledgeFile(makeFile("演示-照片（测试）.jpeg"))).toBeUndefined()
    expect(validateKnowledgeFile(makeFile("演示-大写表格（测试）.XLSX"))).toBeUndefined()
  })

  it("可执行与脚本扩展名在前端即拒绝", () => {
    for (const extension of ["exe", "bat", "cmd", "sh", "ps1", "js", "html", "svg", "jar"]) {
      expect(
        validateKnowledgeFile(makeFile(`演示-文件（测试）.${extension}`)),
        extension,
      ).toBe(KNOWLEDGE_ALLOWED_MESSAGE)
    }
  })

  it("空文件与无扩展名文件拒绝，提示文案与后端白名单一致", () => {
    expect(validateKnowledgeFile(makeFile("演示-空文件（测试）.txt", ""))).toBe("文件内容为空")
    expect(validateKnowledgeFile(makeFile("演示-无扩展名（测试）"))).toBe(
      KNOWLEDGE_ALLOWED_MESSAGE,
    )
    expect(KNOWLEDGE_ALLOWED_MESSAGE).toBe(
      "只允许上传 rar、zip、doc、docx、pdf、jpg、xls、xlsx、ppt、pptx、png、gif、bmp、txt、dwg、dxf 文件",
    )
  })
})