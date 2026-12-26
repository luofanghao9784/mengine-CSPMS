import { useFormDismiss } from "@/components/form-dialog/use-form-dismiss"
import { Checkbox } from "@/components/ui/checkbox"
import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { ArchiveApi, ArchiveFileItem, ArchivePublication, ArchiveRecipient } from "./types"

const publicationOptions = [
  { value: "internal", label: "内部" },
  { value: "public", label: "公开" },
  { value: "specific", label: "特定" },
]
const partyTypes = { authority: "主管部门", owner: "建设单位", contractor: "施工单位" }

interface Sharing {
  publication: ArchivePublication
  sharedPartyIds: string[]
}

export const internalOnly: Sharing = { publication: "internal", sharedPartyIds: [] }

export function PublicationFields({ api, projectId, value, onChange, disabled }: {
  api: ArchiveApi
  projectId: string
  value: Sharing
  onChange: (next: Sharing) => void
  disabled: boolean
}) {
  const [parties, setParties] = useState<ArchiveRecipient[]>()
  const [error, setError] = useState("")
  const { publication, sharedPartyIds } = value
  useEffect(() => {
    if (publication !== "specific" || !api.recipients) return
    let current = true
    setError("")
    setParties(undefined)
    void api.recipients(projectId).then((result) => {
      if (!current) return
      if (result.ok) setParties(result.data.items)
      else setError(result.error.message)
    })
    return () => { current = false }
  }, [api, projectId, publication])

  return (
    <div className="cspms-form-section space-y-2">
      <Label htmlFor="archive-upload-publication">公开方式</Label>
      <Select<ArchivePublication>
        value={publication}
        items={publicationOptions}
        onValueChange={(next) => {
          if (next && next !== publication) onChange({ publication: next, sharedPartyIds: [] })
        }}
      >
        <SelectTrigger id="archive-upload-publication" className="w-full" disabled={disabled}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {publicationOptions.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
        </SelectContent>
      </Select>
      {publication === "specific" && (
        <fieldset disabled={disabled} className="space-y-2">
          <legend className="ly-footnote text-muted-foreground">除项目内部人员外，仅以下选中单位可见。施工单位从项目首页接收。</legend>
          {error ? <p role="alert" className="ly-body text-destructive">{error}</p> :
            !parties ? <p role="status">正在读取项目单位…</p> :
            parties.length === 0 ? <p className="ly-body">本项目暂无可接收资料的单位。</p> : (
              <div className="max-h-44 overflow-y-auto rounded-lg border p-2">
                {parties.map((party) => (
                  <label key={party.id} className="flex items-center gap-2 p-1 ly-body">
                    <Checkbox checked={sharedPartyIds.includes(party.id)}
                      onCheckedChange={(checked) => onChange({
                        publication,
                        sharedPartyIds: checked
                          ? [...sharedPartyIds, party.id]
                          : sharedPartyIds.filter((id) => id !== party.id),
                      })} />
                    <span className="text-muted-foreground">{partyTypes[party.type]}</span>
                    {party.name}
                  </label>
                ))}
              </div>
            )}
          {parties && sharedPartyIds.some((id) => !parties.some((party) => party.id === id)) && (
            <Button type="button" size="sm" variant="outline" onClick={() => onChange({
              publication,
              sharedPartyIds: sharedPartyIds.filter((id) => parties.some((party) => party.id === id)),
            })}>移除已失效的接收单位</Button>
          )}
        </fieldset>
      )}
    </div>
  )
}

export function PublicationDialog({ api, projectId, file, onClose, onSaved }: {
  api: ArchiveApi
  projectId: string
  file: ArchiveFileItem
  onClose: () => void
  onSaved: () => void
}) {
  const [sharing, setSharing] = useState<Sharing>({
    publication: file.publication, sharedPartyIds: file.sharedPartyIds ?? [],
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const originalIds = file.sharedPartyIds ?? []
  const { requestClose, discardDialog } = useFormDismiss({
    open: true,
    dirty: sharing.publication !== file.publication ||
      sharing.sharedPartyIds.length !== originalIds.length ||
      sharing.sharedPartyIds.some((id) => !originalIds.includes(id)),
    busy: saving,
    onClose,
  })
  const save = async () => {
    if (!api.changePublication) return
    setSaving(true)
    try {
      const result = await api.changePublication(projectId, file.id, sharing.publication, sharing.sharedPartyIds)
      if (result.ok) onSaved()
      else setError(result.error.message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose() }}>
      <DialogContent kind="form" className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>调整公开范围</DialogTitle>
          <DialogDescription className="break-all">{file.fileName}.{file.extension}</DialogDescription>
        </DialogHeader>
        <PublicationFields api={api} projectId={projectId} value={sharing} onChange={setSharing} disabled={saving} />
        {error && <p role="alert" className="ly-body text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={requestClose} disabled={saving}>取消</Button>
          <Button onClick={() => void save()} disabled={saving || (sharing.publication === "specific" && !sharing.sharedPartyIds.length)}>保存范围</Button>
        </DialogFooter>
        {discardDialog}
      </DialogContent>
    </Dialog>
  )
}
