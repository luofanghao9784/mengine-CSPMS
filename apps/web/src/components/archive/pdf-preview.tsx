import { useEffect, useRef, useState } from "react"
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist"
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?worker&url"

import { Loader } from "@lanyun/ui"
import { Button } from "@/components/ui/button"

interface PdfPreviewProps {
  url: string
  title: string
  className?: string
  fit?: boolean
  resizing?: boolean
  compatibility?: boolean
}

export function PdfPreview({ url, title, className, fit, resizing, compatibility }: PdfPreviewProps) {
  if (compatibility || navigator.pdfViewerEnabled === false) {
    return <PageReader key={url} url={url} title={title} className={className} />
  }
  return <iframe src={fit ? url + "#navpanes=0&view=Fit" : url} title={title} className={className}
    data-resizing={resizing || undefined} />
}

// 内置 PDF 阅读器不可用时，在本机按页绘制同一份预览，不重复请求业务文件。
function PageReader({ url, title, className = "" }: PdfPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [page, setPage] = useState(1)
  const [error, setError] = useState("")

  useEffect(() => {
    let task: PDFDocumentLoadingTask | undefined
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist")
      if (signal.aborted) return
      GlobalWorkerOptions.workerSrc = workerUrl
      const data = await (await fetch(url, { signal })).arrayBuffer()
      if (signal.aborted) return
      // 扫描件的 JBIG2 和 JPEG 2000 解码器由工作线程按需加载。
      const decoderPath = import.meta.env.DEV ? "node_modules/pdfjs-dist/wasm/" : "pdf-decoders/"
      const wasmUrl = new URL(import.meta.env.BASE_URL + decoderPath, document.baseURI).href
      task = getDocument({ data, useWasm: false, wasmUrl, verbosity: 0 })
      const loaded = await task.promise
      if (!signal.aborted) setPdf(loaded)
    }
    void load().catch(() => {
      if (!signal.aborted) setError("无法读取文档，请重新预览或下载原件。")
    })
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [url])

  useEffect(() => {
    const target = canvas.current
    if (!pdf || !target) return
    let closed = false
    let render: RenderTask | undefined
    async function draw(document: PDFDocumentProxy, surface: HTMLCanvasElement) {
      const current = await document.getPage(page)
      if (closed) return
      const bounds = current.getViewport({ scale: 1 })
      const scale = Math.min(2, 3072 / Math.max(bounds.width, bounds.height))
      const viewport = current.getViewport({ scale })
      surface.width = Math.ceil(viewport.width)
      surface.height = Math.ceil(viewport.height)
      render = current.render({ canvas: surface, viewport })
      await render.promise
      if (!closed) surface.parentElement?.scrollTo(0, 0)
    }
    setError("")
    void draw(pdf, target).catch(() => {
      if (!closed) setError("当前页无法显示，请下载原件查看。")
    })
    return () => {
      closed = true
      render?.cancel()
    }
  }, [page, pdf])

  return (
    <div className={className + " flex flex-col overflow-hidden bg-card"}>
      {pdf && pdf.numPages > 1 && (
        <div className="flex items-center justify-center gap-3 py-2">
          <Button type="button" variant="outline" size="xs" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</Button>
          <span className="tnum ly-footnote" aria-live="polite">{page} / {pdf.numPages}</span>
          <Button type="button" variant="outline" size="xs" disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>下一页</Button>
        </div>
      )}
      {error && <p role="alert" className="p-3 ly-body text-destructive">{error}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        {!pdf && !error && (
          <div className="grid h-full place-items-center">
            <Loader label="正在加载文档…" />
          </div>
        )}
        <canvas ref={canvas} hidden={!pdf || !!error} aria-label={title + " 第 " + page + " 页"} className="mx-auto w-full" />
      </div>
    </div>
  )
}
