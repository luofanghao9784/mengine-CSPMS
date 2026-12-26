import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { SiteCamera } from "./camera"
import { selectPhotos, uploadBatch } from "./photos"

vi.mock("@/lib/api/client", () => ({
  apiRequest: async () => ({
    ok: true,
    data: { project: "测试项目", author: "测试人员", weather: "", batchId: "测试批次" },
  }),
}))

vi.mock("./photos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./photos")>()),
  captureFrame: async () => new Blob(["测试照片"], { type: "image/jpeg" }),
  stamp: async () => new Blob(["测试水印"], { type: "image/jpeg" }),
  selectPhotos: vi.fn(async () => []),
  uploadBatch: vi.fn(async () => ["测试照片一", "测试照片二", "测试照片三"]),
}))

it("移动连拍按快门时的坐标分别保存，定位失败不复用旧坐标，预览停止定位", async () => {
  const clearWatch = vi.fn()
  const stop = vi.fn()
  let update: PositionCallback
  let fail: () => void
  const watchPosition = vi.fn((success: PositionCallback, error: () => void) => {
    update = success
    fail = error
    return 7
  })
  const getUserMedia = async () => ({ getTracks: () => [{ stop }] })
  vi.stubGlobal(
    "navigator",
    Object.create(navigator, {
      geolocation: { value: { watchPosition, clearWatch } },
      mediaDevices: { value: { getUserMedia } },
    }),
  )
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)

  try {
    const close = vi.fn()
    render(
      <SiteCamera
        projectId="测试项目"
        initial={{ category: "photo", part: "", subject: "" }}
        hazards={[]}
        canArchive
        onClose={close}
        onRecord={vi.fn()}
      />,
    )
    await waitFor(() => expect(watchPosition).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("button", { name: "查看影像" })).not.toBeInTheDocument()
    const take = async (count: number) => {
      fireEvent.click(screen.getByRole("button", { name: "拍照" }))
      await screen.findByText("预览 " + count + " 张")
    }
    act(() => update({ coords: { longitude: 110, latitude: 20 } } as GeolocationPosition))
    await take(1)
    act(() => update({ coords: { longitude: 111, latitude: 21 } } as GeolocationPosition))
    await take(2)
    act(() => fail())
    await take(3)
    fireEvent.click(screen.getByRole("button", { name: "预览" }))
    expect(clearWatch).toHaveBeenCalledWith(7)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("button", { name: "稍后整理" })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "确认上传" }))
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1))
    expect(selectPhotos).toHaveBeenCalledWith("测试项目", ["测试照片一", "测试照片二", "测试照片三"], "archive")
    const shots = vi.mocked(uploadBatch).mock.calls[0]![3]
    expect(shots.map((shot) => shot.location)).toEqual(["110.00000°E 20.00000°N", "111.00000°E 21.00000°N", ""])
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
