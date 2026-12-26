import { expect, it } from "vitest"
import {
  fillFromScene,
  initialScene,
  photoCapacity,
  photoDefinition,
  validatePhotoScene,
  watermarkDetails,
} from "./scenes"

it("设备报验占用报验表的文件名额，设备进场验收仍是独立表单", () => {
  const equipment = initialScene("material_inspection.equipment")
  const entry = initialScene("acceptance.equipment_entry")
  expect(photoDefinition(equipment.category)?.subType).toBe("entry")
  expect(fillFromScene({}, { ...equipment, subject: "测试设备" })).toEqual({
    category: "equipment",
    name: "测试设备",
  })
  expect(photoCapacity(equipment, 1)).toBe(2)
  expect(photoCapacity(equipment, 3)).toBe(0)
  expect(fillFromScene({}, { ...entry, subject: "测试设备" })).toEqual({ equipmentName: "测试设备" })
  expect(photoCapacity(entry, 3)).toBe(Infinity)
})

it("分栏补拍只开放指定栏目，长检查内容留在原表单", () => {
  const values = { content: "测试检查内容".repeat(40) }
  const scene = initialScene("check.migrant_worker", values, "other_check_record")
  expect(photoDefinition(scene.category)?.destinations.map((field) => field.code)).toEqual([
    "spot_check_form",
    "other_check_record",
  ])
  expect(scene.fieldCode).toBe("other_check_record")
  expect(photoCapacity(scene, 2)).toBe(1)
  expect(scene.subject).toMatch(/…$/u)
  expect(fillFromScene(values, { ...scene, part: "测试检查人" })).toEqual({ ...values, inspector: "测试检查人" })
  expect(initialScene("check.external", {}, "sign_in_photos").fieldCode).toBe("sign_in_photos")
})

it("专项检查水印显示类别名称，回填使用选项值且保留已填主题", () => {
  const scene = initialScene("check.special", { category: "safety", topic: "测试主题", checkDate: "2026-12-22" })
  expect(watermarkDetails(scene)).toBe("专项检查 · 测试主题 · 安全类 · 2026-12-22")
  expect(fillFromScene({ topic: "测试原主题" }, scene)).toEqual({
    topic: "测试原主题",
    category: "safety",
    checkDate: "2026-12-22",
  })
})

it("会议时间只带入明确填写的日期和时刻，危大验收关联项目清单", () => {
  const meeting = initialScene("meeting.regular", { meetingName: "测试例会" })
  expect(fillFromScene({}, meeting)).toEqual({ meetingName: "测试例会" })
  expect(() => validatePhotoScene({ ...meeting, extra: "2026-12-22T" }, true)).toThrow("请选择完整的会议时间")
  expect(fillFromScene({}, { ...meeting, extra: "2026-12-22T09:31" }).meetingAt).toBe("2026-12-22T09:31")
  const hazard = initialScene("acceptance.hazard")
  expect(() => validatePhotoScene(hazard, true)).toThrow("请选择危大工程")
  expect(fillFromScene({}, { ...hazard, hazardId: "测试清单" }).hazardId).toBe("测试清单")
})
