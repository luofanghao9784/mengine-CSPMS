const unsupported = "当前浏览器无法录音，请手动填写"

function audioData(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("读取录音失败，请重新录音"))
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "")
    reader.readAsDataURL(blob)
  })
}

/** 只在主动按下按钮后开启麦克风。取消、离开表单及延迟授权均须释放设备。 */
export async function recordVoice(signal: AbortSignal, started: (finish: () => void) => void) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error(unsupported)
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const release = () => stream.getTracks().forEach(track => track.stop())
  if (signal.aborted) {
    release()
    throw signal.reason
  }
  const parts: Blob[] = []
  try {
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
      .find(type => MediaRecorder.isTypeSupported(type))
    if (!mimeType) throw new Error(unsupported)
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32000 })
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        if (recorder.state !== "inactive") recorder.stop()
      }
      const cancel = () => {
        finish()
        reject(signal.reason)
      }
      const limit = window.setTimeout(finish, 90000)
      function cleanup() {
        window.clearTimeout(limit)
        signal.removeEventListener("abort", cancel)
      }
      recorder.ondataavailable = event => {
        if (!signal.aborted && event.data.size) parts.push(event.data)
      }
      recorder.onerror = () => {
        cleanup()
        reject(new Error("录音中断，请重新录音"))
      }
      recorder.onstop = () => {
        cleanup()
        resolve()
      }
      try {
        recorder.start()
        signal.addEventListener("abort", cancel, { once: true })
        started(finish)
      } catch (error) {
        cleanup()
        reject(error)
      }
    })
  } finally {
    release()
  }
  signal.throwIfAborted()
  const audio = new Blob(parts)
  if (audio.size < 16) throw new Error("没有录到声音，请重新录音")
  if (audio.size > 2 * 1024 * 1024) throw new Error("录音过大，请分段描述")
  return audioData(audio)
}
