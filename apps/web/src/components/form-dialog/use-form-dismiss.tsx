import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

interface FormDismissOptions {
  open: boolean
  dirty: boolean
  busy?: boolean
  onClose: () => void
}

/** 只拦截用户发起的关闭。保存成功时由调用方直接收起表单。 */
export function useFormDismiss({ open, dirty, busy = false, onClose }: FormDismissOptions) {
  const [discardOpen, setDiscardOpen] = useState(false)

  useEffect(() => {
    if (!open || busy) setDiscardOpen(false)
  }, [open, busy])

  const requestClose = () => {
    if (busy) return
    if (dirty) setDiscardOpen(true)
    else onClose()
  }

  const confirmDiscard = () => {
    if (busy) return
    setDiscardOpen(false)
    onClose()
  }

  return {
    requestClose,
    discardDialog: (
      <Dialog open={open && discardOpen && !busy} onOpenChange={setDiscardOpen}>
        <DialogContent kind="alert">
          <DialogHeader>
            <DialogTitle>放弃未保存的修改？</DialogTitle>
            <DialogDescription>关闭后，尚未保存的修改将丢失。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiscardOpen(false)}>
              继续编辑
            </Button>
            <Button variant="destructive" onClick={confirmDiscard}>
              放弃修改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  }
}
