/** 新标签页异步读取内容，等浏览器加载后再释放临时地址。 */
export function openBlobPreview(blob: Blob) {
  const url = URL.createObjectURL(blob)
  window.open(url, "_blank", "noopener,noreferrer")
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
