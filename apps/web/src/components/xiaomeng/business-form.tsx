import { Button } from "@/components/ui/button"
import { Grid, Field, TextArea } from "@lanyun/ui"
import { DateInput } from "@/components/ui/input"
import { OptionSelect } from "@/components/ui/select"
import { useEffect, useId, useState } from "react"
import { apiRequest } from "@/lib/api/client"
import {
  DAILY_RECORD_GROUPS, findRecordGroup, findRecordSubType, recordTailCapability,
  type RecordSubTypeDef,
} from "../daily-records/catalog"
import { collectRecordContent, validateRecordContent, valuesFromContent } from "../daily-records/record-content"
import { ContractFileSelect } from "../daily-records/contract-file-select"
import { RecordFieldControl } from "../daily-records/fields/record-field-control"
import { RichField, formatPayload, type Formatting } from "../daily-records/rich-field"
import type { HazardOption } from "../daily-records/types"
import { CONSTRUCTION_PURPOSE_OPTIONS } from "../project-home/types"
import { HAZARD_STATUS_OPTIONS, HAZARD_UPLOAD_ITEMS } from "../hazards/types"
import { asObject, businessLabel, isObjectIdentifier, FieldIssue, fieldsFor, type BusinessTool, type Fields, type Manifest, type ToolField, type Values } from "./business-api"
import styles from "./business.module.css"

const choices: Record<string, string> = {
  true: "是", false: "否", active: "启用", inactive: "停用", male: "男", female: "女",
  company_admin: "公司管理员", company_user: "普通用户", company_special: "特殊用户", company_readonly: "只读用户",
  prof_supervisor: "专业监理工程师", safety_supervisor: "安全监理工程师", inspector: "监理员",
  authority: "主管部门", owner: "建设单位", contractor: "施工单位", daily_record: "每日记录",
  weekly: "周报", monthly: "月报", weekly_report: "监理周报", monthly_report: "监理月报",
  in_progress: "进行中", closing: "申请结束", closed: "已办结",
  close: "办结", approve: "通过", reject: "驳回",
  draft: "暂存", submit: "提交审批", submitted: "待审批", returned: "已退回", approved: "已通过", rejected: "不通过",
  reported: "已上报", mineReturned: "我的退回", public: "公开", internal: "内部", specific: "特定公开",
  kb_normal: "普通", kb_public: "公开", kb_internal: "内部", kb_company: "公司",
  all: "全部", company: "公司", platform: "平台", project: "项目", pending: "待处理", handled: "已处理",
  open: "未完成", overdue: "已逾期", waiting: "待回复", review: "待复查", billing: "调整计费", offer: "报价",
  reply_file: "回复文件", image: "图片", contact_form_image: "联系单图片", notice_image: "通知单图片",
  record_file: "记录或报告文件", record_image: "记录图片", form_file: "表单文件", form_image: "表单图片",
  contract_missing: "缺合同金额", progress_missing: "缺监理费进度", over_contract: "超出合同金额",
  missing: "未计费", above: "高于报价", below: "低于报价", matched: "与报价相符",
}

export function displayChoice(value: unknown) {
  const key = String(value)
  return Object.hasOwn(choices, key) ? choices[key]! : key
}

function recordForm(args: Values) {
  return findRecordSubType(String(args.groupCode), String(args.subType))
}

export function formFields(tool: BusinessTool, values: Values, manifest: Manifest) {
  const fields = fieldsFor(tool)
  if (tool.id === "record_create" || tool.id === "record_edit") {
    const sub = recordForm(values)
    const tail = recordTailCapability(sub)
    if (!tail.files) delete fields.fileIds
    if (!tail.images) delete fields.imageIds
    if (!tail.watermark) delete fields.watermark
    if (!tail.noticeForm) {
      delete fields.contactForm
      delete fields.notice
    }
    if (sub?.uploads?.length) {
      fields.formUploads = {
        type: "object",
        fields: Object.fromEntries(sub.uploads.map((upload) => [upload.code, { type: "list", label: upload.label }])),
      }
    } else delete fields.formUploads
  }
  if (fields.code && fields.subType) {
    const ledger = manifest.ledgers.find((item) => item.code === values.code)
    if (ledger?.subTypes.length === 0) {
      delete fields.subType
      delete fields.status
    } else if (ledger && tool.id !== "ledger_records") {
      fields.subType = { ...fields.subType, required: true }
    }
  }
  if (tool.id === "pending" && values.targetType !== "daily_record") delete fields.groupCode
  return fields
}

export function prepareValues(fields: Fields, values: Values, labels: Record<string, string>, prefix = ""): Values {
  const args: Values = {}
  for (const [key, field] of Object.entries(fields)) {
    const label = businessLabel(field.label ?? labels[key] ?? key)
    let value = values[key]
    if (key === "formatting") continue
    if (key === "sharedPartyIds" && values.publication !== "specific") {
      if (field.required) args[key] = []
      continue
    }
    if (field.type === "object" && key === "content") {
      const sub = recordForm(values)
      if (!sub) throw new FieldIssue(values.groupCode ? "subType" : "groupCode", "请先选择记录分组及子类")
      const { arrays, values: inputs } = valuesFromContent(sub, asObject(value))
      value = collectRecordContent(sub, inputs, arrays)
      const issue = validateRecordContent(sub, asObject(value))
      if (issue) {
        const missing = sub.fields.find((item) => issue.includes(item.label))
        throw new FieldIssue(missing ? `content.${missing.id}` : key, issue)
      }
    }
    if (value === null && field.nullable) {
      args[key] = null
      continue
    }
    if (typeof value === "string") value = value.trim()
    if (value === undefined || value === null || value === "") {
      if (field.required) throw new FieldIssue(prefix + key, `请填写${label}`)
      continue
    }
    if (field.type === "number") {
      value = Number(value)
      if (!Number.isFinite(value)) throw new FieldIssue(prefix + key, `请检查${label}`)
    }
    if (field.options && !field.options.includes(value as string | number)) throw new FieldIssue(prefix + key, `请重新选择${label}`)
    if (field.type === "list" && typeof value === "string") value = value.split(/[,，\n]/u).map((v) => v.trim()).filter(Boolean)
    if (field.type === "array" && Array.isArray(value)) {
      value = value.map((row) => prepareValues(field.fields!, asObject(row), labels))
    }
    if (field.type === "object" && field.fields) value = prepareValues(field.fields, asObject(value), labels, prefix + key + ".")
    args[key] = value
  }
  if (fields.formatting && values.formatting) {
    const inputs = fields.content?.type === "object" ? asObject(values.content) : values
    Object.assign(args, formatPayload(inputs as Record<string, string>, values.formatting as Formatting))
  }
  return args
}

export interface Selection {
  label: string
  accept: (id: string) => void
}

interface FormProps {
  manifest: Manifest
  tool: BusinessTool
  fields: Fields
  projectId?: string
  values: Values
  change: (values: Values) => void
  choose: (tool: BusinessTool, values: Values, selection: Selection) => void
  parent?: string
  root?: Values
  selectedNames?: Record<string, string>
  locked?: Values
}

function DailyContent({ sub, values, change, projectId }: Pick<FormProps, "values" | "change" | "projectId"> & {
  sub: RecordSubTypeDef
}) {
  const prefix = useId()
  const content = asObject(values.content)
  const formatting = values.formatting as Formatting | undefined
  const inputs = valuesFromContent(sub, content)
  const [hazards, setHazards] = useState<HazardOption[]>([])
  const [error, setError] = useState("")
  useEffect(() => {
    if (!projectId || !sub.fields.some((field) => field.type === "hazard")) return
    const controller = new AbortController()
    void apiRequest<{ items: HazardOption[] }>(`/projects/${projectId}/daily-records/hazard-options`,
      { signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return
      if (response.ok) setHazards(response.data.items)
      else setError(response.error.message)
    })
    return () => controller.abort()
  }, [sub, projectId])
  return <fieldset className={styles.nested}>
    <legend>{sub.label}</legend>
    {error && <p role="alert">{error}</p>}
    <Grid min={208} className="cspms-field-grid">
      {sub.fields.map((field) => {
        const id = prefix + field.id
        const value = inputs.values[field.id] ?? ""
        const setValue = (next: unknown) => change({ ...values, content: { ...content, [field.id]: next } })
        return <div key={id} className={styles.record}>
          <label htmlFor={id}>{field.label}{field.required && " *"}</label>
          {field.id === "contractFileId" && projectId ?
            <ContractFileSelect id={id} projectId={projectId} value={value} onChange={setValue} /> :
            field.type === "textarea" ?
            <RichField id={id} required={field.required} value={value} label={field.label} readOnly={false} ranges={formatting?.[field.id]}
              maxLength={field.maxLength} onChange={(text, ranges) => change({
                ...values, content: { ...content, [field.id]: text }, formatting: { ...formatting, [field.id]: ranges ?? [] },
              })} /> :
            <RecordFieldControl field={field} inputId={id} value={value} readOnly={false}
              hazardOptions={hazards} tableRows={inputs.arrays[field.id]} onTableChange={setValue}
              onChange={(next) => setValue(field.type === "checklist" ? JSON.parse(next) : next)} />}
        </div>
      })}
    </Grid>
  </fieldset>
}

export function optionsFor(key: string, field: ToolField, { manifest, tool, values }: Pick<FormProps, "manifest" | "tool" | "values">) {
  if (field.type === "boolean") return [{ code: "true", name: "是" }, { code: "false", name: "否" }]
  if (key === "groupCode") return DAILY_RECORD_GROUPS.map(({ code, label }) => ({ code, name: label }))
  if (key === "category") return manifest.hazards.map((item) => ({ code: String(item.value), name: item.name }))
  if (key === "content" && tool.body.isSuperDanger) {
    return manifest.hazards.find((item) => item.value === values.category)?.children
      .map((item) => ({ code: item.value, name: item.value })) ?? []
  }
  if (key === "uploadItem") return HAZARD_UPLOAD_ITEMS.map((item) => ({ code: item.key, name: item.label }))
  if (key === "code") return manifest.ledgers
  if (key === "subType") {
    const types = values.code
      ? manifest.ledgers.find((item) => item.code === values.code)?.subTypes
      : findRecordGroup(String(values.groupCode))?.subTypes
    return (types ?? []).map(({ code, label }) => ({ code, name: label }))
  }
  if (key === "folder" || key === "folderCode") {
    if (tool.id.startsWith("archive_")) return manifest.archiveFolders.filter((f) => key === "folder" || f.leaf)
    return manifest.knowledgeFolders.filter((f) => tool.id !== "knowledge_upload" || f.code !== "kb270")
  }
  if (key === "constructionPurpose") return CONSTRUCTION_PURPOSE_OPTIONS.map((v) => ({ code: String(v.value), name: v.label }))
  if (key === "status" && field.type === "number") return HAZARD_STATUS_OPTIONS.map((v) => ({ code: v.value, name: v.label }))
  return field.options?.map((v) => ({ code: String(v), name: displayChoice(v) }))
}

const dateField = /Date$|^date$|^from$|^to$|^period(Start|End)$|Time$|^validUntil$/u

// 在已有业务查询里选人、项目和资料。未获查询权限时不提供关联入口。
export function sourceFor(key: string, tool: BusinessTool, parent?: string) {
  const platform = tool.scope === "platform"
  if (key === "tenantId") return "tenants"
  if (key === "projectId") return platform ? "platform_projects" : "projects"
  if (key === "projectIds") return platform ? "platform_project_options" : "projects"
  if (key === "destinationProjectId" || key === "expectedProjectId") return "projects"
  if (key === "chiefMemberId" || key === "tenantMemberId") return "chief_candidates"
  if (key === "projectMemberId") return "project_staff"
  if (key === "memberId" && tool.id.includes("contact")) return platform ? "platform_party_detail" : "party_detail"
  if (key === "memberId" || key === "memberIds") return platform ? "platform_users" : "members"
  if (key === "partyId") return platform ? "platform_parties" : "parties"
  if (key === "workerId") return "workers"
  if (key === "weatherId") return "weather_list"
  if (key === "contractorId" || key === "replyId" || key === "attachmentId") return "event_detail"
  if (key === "hazardId") return "hazards"
  if (key === "sharedPartyIds") return "archive_recipients"
  if (key === "rid") return "records"
  if (key === "wid") return "weekly_reports"
  if (key === "mid") return "monthly_reports"
  if (key === "fileId" || key === "fileIds" && tool.id === "archive_batch") {
    if (tool.id.startsWith("archive_")) return "archive_files"
    if (tool.id.startsWith("received_")) return "project_home"
    if (tool.id.startsWith("knowledge_")) return "knowledge_files"
    if (tool.id.startsWith("standard_")) return "standards"
    if (tool.id.startsWith("platform_")) return "platform_files"
  }
  if (key === "fileIds" || key === "imageIds" || parent === "formUploads") return "record_upload"
  if (key === "documentFileId") return "hazard_upload"
  if (key === "ids" || key === "id") {
    if (tool.id.startsWith("event_")) return "events"
    const lists: Record<string, string> = {
      approve: "pending", return_report: "pending", instant_decide: "instant_pending",
      members_delete: "members", projects_close: "projects", projects_delete: "projects",
      workers_delete: "workers", records_delete: "records", weekly_delete: "weekly_reports",
      monthly_delete: "monthly_reports", qualifications_delete: "qualifications", qualification_edit: "qualifications",
      rectify: "project_home",
    }
    return lists[tool.id]
  }
  return undefined
}

export function BusinessFields(props: FormProps) {
  const { fields, values, change, manifest, tool } = props
  const prefix = useId()
  const sub = recordForm(values)
  return <div className={styles.fields}>
    {Object.entries(fields).map(([key, field]) => {
      if (key === "reviewVersion") return null
      if (key === "formatting" || (key === "sharedPartyIds" && values.publication !== "specific")) return null
      const id = prefix + key
      const value = values[key]
      const label = businessLabel(field.label ?? manifest.labels[key] ?? key)
      const title = label + (field.required ? " *" : "")
      if (!props.parent && props.locked?.[key] !== undefined) {
        if (["updatedAt", "rowSnapshot"].includes(key)) return null
        if (tool.path.includes(":" + key)) {
          if (isObjectIdentifier(key)) return null
          const option = optionsFor(key, field, props)?.find(item => item.code === value)
          if (key === "code" && !option) return null
          return <label key={key} className={styles.field}>{label}
            <Field className={styles.input} readOnly value={option?.name ?? String(value)} />
          </label>
        }
      }
      const update = (next: unknown) => {
        const changed = { ...values, [key]: next }
        if (key === "targetType") {
          delete changed.groupCode
          delete changed.id
          delete changed.ids
        }
        if (key === "category") {
          delete changed.content
          delete changed.isSuperDanger
        }
        if (key === "content" && tool.body.isSuperDanger) {
          const category = manifest.hazards.find((item) => item.value === values.category)
          changed.isSuperDanger = category?.children.find((item) => item.value === next)?.is_super_danger
        }
        if (key === "groupCode" || key === "code") delete changed.subType
        if (key === "code") {
          const types = manifest.ledgers.find((entry) => entry.code === next)?.subTypes
          if (types?.length === 1) changed.subType = types[0]?.code
        }
        if (key === "groupCode" || key === "subType") {
          delete changed.content
          delete changed.formatting
          delete changed.formUploads
        }
        change(changed)
      }
      if (key === "content" && field.type === "object") {
        return sub && <DailyContent key={sub.code} sub={sub} values={values} change={change} projectId={props.projectId} />
      }
      const source = sourceFor(key, tool, props.parent)
      const lookup = source && manifest.tools.find((item) => item.id === source)
      const select = lookup && <Button size="xs" variant="outline" type="button" onClick={() => {
        const root = props.root ?? values
        const initial: Values = {}
        for (const name of ["tenantId", "type", "groupCode", "targetType", "projectId", "partyId", "uploadItem"]) {
          const previous = values[name] ?? root[name]
          if (previous !== undefined && Object.hasOwn(fieldsFor(lookup), name)) initial[name] = previous
        }
        if (source === "event_detail" && root.id) initial.id = root.id
        if (source === "parties" && !initial.type) initial.type = "contractor"
        if (source === "record_upload") {
          if (props.parent === "formUploads") {
            const upload = recordForm(root)?.uploads?.find((item) => item.code === key)
            initial.slot = upload?.kind === "image" ? "form_image" : "form_file"
          } else if (key === "imageIds") {
            initial.slot = props.parent === "notice" ? "notice_image" :
              props.parent === "contactForm" ? "contact_form_image" : "record_image"
          } else initial.slot = "record_file"
        }
        props.choose(lookup, initial, {
          label,
          accept: (picked) => {
            const list = Array.isArray(value) ? value : String(value ?? "").split(/[,，\n]/u).map((v) => v.trim()).filter(Boolean)
            update(field.type === "list" ? [...new Set([...list, picked])] : picked)
          },
        })
      }}>{lookup.transfer === "upload" ? "上传附件" : "选择对象"}</Button>
      const clear = field.nullable && <Button size="xs" variant="outline" type="button"
        onClick={() => update(value === null ? undefined : null)}>{value === null ? "撤销清空" : "设为空"}</Button>
      if (value === null && field.nullable) {
        return <div key={key} className={styles.inline}>{title} · 提交时清空 {clear}</div>
      }
      if (field.fields) {
        const many = field.type === "array"
        const items: unknown[] = many && Array.isArray(value) ? value : value || field.required ? [value] : []
        return <fieldset key={key} className={styles.nested}>
          <legend>{title}</legend>
          {items.map((row, index) => <div key={index} className={styles.entry}>
            <BusinessFields {...props} parent={key} root={props.root ?? values} fields={field.fields!} values={asObject(row)}
              change={(next) => update(many ? items.map((item, i) => i === index ? next : item) : next)} />
            {(many || !field.required) && <Button size="xs" variant="outline" type="button"
              onClick={() => update(many ? items.filter((_, i) => i !== index) : undefined)}>移除此项</Button>}
          </div>)}
          {(many || !items.length) && <Button size="xs" variant="outline" type="button"
            onClick={() => update(many ? [...items, {}] : {})}>添加{label}</Button>}
          {clear}
        </fieldset>
      }
      if (isObjectIdentifier(key) || props.parent === "formUploads") {
        const chosen = Array.isArray(value) ? value : value ? [value] : []
        const names = chosen.map(item => props.selectedNames?.[String(item)]).filter(Boolean)
        return <div key={key} className={styles.field}>
          <div className={styles.inline}>{title}{select}{clear}</div>
          {chosen.length > 0 ? <div className={styles.inline}>
            {names.length === chosen.length ? names.join("、") : "已选择 " + chosen.length + " 项"}
            {select && <Button size="xs" variant="outline" type="button" onClick={() => update(undefined)}>重新选择</Button>}
          </div> : !select && <span>请从对应的查询结果进入</span>}
        </div>
      }
      const text = Array.isArray(value) ? value.join(", ") : String(value ?? "")
      const options = optionsFor(key, field, props)
      const rich = fields.formatting && !options && (/^(weekly|monthly)_/u.test(tool.id)
        ? !["periodStart", "periodEnd", "wid", "mid", "fileIds"].includes(key) : key === "reason" || key === "content")
      const multiline = rich || field.type === "list" || ["remark", "note", "reason", "conclusion", "content", "description"].includes(key)
      const formatting = values.formatting as Formatting | undefined
      return <div key={key} className={multiline ? styles.full : styles.field}>
        <div className={styles.inline}><label htmlFor={id}>{title}</label>{select}{clear}</div>
        {options ?
          <OptionSelect
            className="w-full" id={id} disabled={key === "isSuperDanger"} value={text}
            options={[
              { value: "", label: field.required ? "请选择" : "不指定" },
              ...options.map((opt) => ({ value: String(opt.code), label: opt.name })),
            ]}
            onValueChange={(raw) => {
              if (!raw) update(undefined)
              else if (field.type === "boolean") update(raw === "true")
              else update(field.type === "number" ? Number(raw) : raw)
            }}
          /> : rich ?
          <RichField id={id} label={label} required={field.required} value={text} readOnly={false} ranges={formatting?.[key]}
            onChange={(next, ranges) => change({ ...values, [key]: next, formatting: { ...formatting, [key]: ranges ?? [] } })} /> :
          multiline ?
          <TextArea id={id} className={styles.input} rows={2} value={text}
            placeholder={field.type === "list" ? "多项用逗号或换行分隔" : undefined} onChange={(event) => update(event.target.value)} /> :
          field.type !== "number" && dateField.test(key) ?
          <DateInput id={id} value={text} onValueChange={update} /> :
          <Field id={id} className={styles.input} type={field.type === "number" ? "number" : "text"}
            step="any" value={text} autoComplete="off" onChange={(event) => update(event.target.value)} />}
      </div>
    })}
  </div>
}
