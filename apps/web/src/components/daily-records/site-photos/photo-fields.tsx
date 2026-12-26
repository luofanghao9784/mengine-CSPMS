import { useEffect, useState, type KeyboardEventHandler } from "react"
import {
  DatePicker,
  TimePicker,
  TreeSelect,
  Field,
  FormGroup,
  FormRow,
  IconButton,
  Loader,
  Notice,
  Select,
  Stack,
} from "@lanyun/ui"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { initialScene, materialOptions, photoDefinition, purposeTree } from "./scenes"
import type { HazardOption } from "../types"
import { stamp, stampLines, type PhotoContext, type RecordPhotos, type Scene, type Shot } from "./photos"

export interface CameraProps {
  projectId: string
  initial: Scene
  hazards: readonly HazardOption[]
  inForm?: boolean
  chooseMaterial?: boolean
  existingCount?: number
  canArchive: boolean
  onClose: () => void
  onRecord: (photos: RecordPhotos) => void
}

export function Preview({ shot, scene, info }: { shot: Shot; scene: Scene; info: Omit<PhotoContext, "batchId"> }) {
  const [url, setUrl] = useState("")
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true
    let current = ""
    setError("")
    const timeout = setTimeout(() => {
      void stamp(shot, stampLines(info, scene, shot))
        .then((blob) => {
          if (!active) return
          current = URL.createObjectURL(blob)
          setUrl(current)
        })
        .catch((reason) => {
          if (active) setError(reason instanceof Error ? reason.message : "无法读取照片")
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timeout)
      if (current) URL.revokeObjectURL(current)
    }
  }, [shot, scene, info])
  if (error) return <Notice tone="red" title={error} />
  return url ? <img className="site-viewfinder" src={url} alt="水印预览" /> : <Loader label="生成水印" />
}

export function PhotoPager({
  index,
  count,
  onChange,
  onKeyDown,
}: {
  index: number
  count: number
  onChange: (value: number) => void
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>
}) {
  return (
    <Stack direction="row" gap="xs" onKeyDown={onKeyDown}>
      {count > 1 && (
        <IconButton label="上一张" disabled={!index} onClick={() => onChange(index - 1)}>
          <ChevronLeft size={16} strokeWidth={1.6} />
        </IconButton>
      )}
      <span className="ly-num" aria-live="polite">
        {index + 1} / {count}
      </span>
      {count > 1 && (
        <IconButton label="下一张" disabled={index === count - 1} onClick={() => onChange(index + 1)}>
          <ChevronRight size={16} strokeWidth={1.6} />
        </IconButton>
      )}
    </Stack>
  )
}

export function PhotoFields({
  scene,
  onChange,
  hazards,
  fixed,
  chooseMaterial,
}: {
  scene: Scene
  onChange: (scene: Scene) => void
  hazards: readonly HazardOption[]
  fixed?: Scene
  chooseMaterial?: boolean
}) {
  const definition = photoDefinition(scene.category)
  const selectPurpose = (category: string) => {
    if (category === scene.category) return
    const next = initialScene(category)
    const keepPart = (value: string) =>
      value === "photo" ||
      photoDefinition(value)?.fields.some(({ key, field }) => key === "part" && field.label.includes("部位"))
    if (keepPart(category) && keepPart(scene.category)) next.part = scene.part
    if (definition?.material && photoDefinition(category)?.material) {
      onChange({ ...scene, category })
    } else onChange(next)
  }
  return (
    <FormGroup>
      {!fixed && (
        <FormRow label="拍摄用途">
          <TreeSelect
            variant="field"
            label="拍摄用途"
            searchable
            leafOnly
            defaultExpandDepth={0}
            options={purposeTree}
            value={scene.category}
            onChange={selectPurpose}
          />
        </FormRow>
      )}
      {fixed && chooseMaterial && (
        <FormRow label="报验类型">
          <Select
            variant="field"
            label="报验类型"
            options={materialOptions}
            value={scene.category}
            onChange={selectPurpose}
          />
        </FormRow>
      )}
      {!fixed && definition?.destinations.length ? (
        <FormRow label="照片归属">
          <Select
            variant="field"
            label="照片归属"
            options={definition.destinations.map((item) => ({
              label: item.label.replace(/^上传/u, ""),
              value: item.code,
            }))}
            value={scene.fieldCode}
            onChange={(fieldCode) => onChange({ ...scene, fieldCode })}
          />
        </FormRow>
      ) : null}
      {scene.category.endsWith(".hazard") && (
        <FormRow label="危大工程">
          <Select
            variant="field"
            label="危大工程"
            placeholder="选择清单"
            disabled={!!fixed?.hazardId}
            value={scene.hazardId ?? ""}
            options={hazards.map((item) => ({ value: item.id, label: item.label }))}
            onChange={(hazardId) => onChange({ ...scene, hazardId })}
          />
        </FormRow>
      )}
      {!definition && (
        <FormRow label="拍摄部位">
          <Field
            aria-label="拍摄部位"
            maxLength={100}
            value={scene.part}
            onChange={(event) => onChange({ ...scene, part: event.target.value })}
          />
        </FormRow>
      )}
      {definition?.fields.map(({ key, field }) => {
        const value = scene[key] ?? ""
        const locked = !!fixed?.[key]
        const update = (input: string) => onChange({ ...scene, [key]: input })
        const label = field.label
        return (
          <FormRow key={field.id} label={label}>
            {field.type === "select" ? (
              <Select
                variant="field"
                label={label}
                options={[...field.options]}
                value={value}
                disabled={locked}
                onChange={update}
              />
            ) : field.type === "date" ? (
              <DatePicker
                label={label}
                value={value || null}
                disabled={locked}
                clearable
                onChange={(date) => update(date ?? "")}
              />
            ) : field.type === "datetime" ? (
              <Stack direction="row" wrap gap="xs">
                <DatePicker
                  label="会议日期"
                  value={value.slice(0, 10) || null}
                  disabled={locked}
                  clearable
                  onChange={(date) => update(date ? date + "T" + value.slice(11) : "")}
                />
                <TimePicker
                  variant="field"
                  label="会议时刻"
                  minuteStep={1}
                  value={value.slice(11)}
                  disabled={locked || !value}
                  onChange={(time) => update(value.slice(0, 10) + "T" + time)}
                />
              </Stack>
            ) : (
              <Field
                aria-label={label}
                readOnly={locked}
                maxLength={100}
                value={value}
                onChange={(event) => update(event.target.value)}
              />
            )}
          </FormRow>
        )
      })}
    </FormGroup>
  )
}
