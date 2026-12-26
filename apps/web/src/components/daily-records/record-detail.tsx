import { Section } from "@lanyun/ui"
import { StatusTag } from "@/components/business/status-tag"
import { findRecordSubType, recordUploadFields, RECORD_STATUS_META } from "./catalog"
import { NoticeContactFormsView } from "./notice-contact-forms"
import { RecordContentView } from "./record-content-view"
import { RecordFormUploadsView } from "./record-form-uploads"
import { RecordTailUploadsView, type RecordTailAttachmentApi } from "./record-tail-uploads"
import type { DailyRecordItem } from "./types"

/** 从事件追溯时也展示同一份只读资料，沿用每日记录的附件权限。 */
export function RecordDetail({ detail, projectName, attachments }: {
  detail: DailyRecordItem
  projectName: string
  attachments: RecordTailAttachmentApi
}) {
  const definition = findRecordSubType(detail.groupCode, detail.subType)
  const status = RECORD_STATUS_META[detail.status]
  return (
    <>
      <Section title="记录内容" actions={<StatusTag status={status.label} tone={status.tone} />}>
        {definition ? (
          <RecordContentView subType={definition} content={detail.content} formatting={detail.formatting} />
        ) : <p className="ly-body wrap-anywhere">{detail.summary}</p>}
      </Section>
      <RecordFormUploadsView fields={recordUploadFields(definition)} formUploads={detail.formUploads} api={attachments} />
      <NoticeContactFormsView contactForm={detail.contactForm} notice={detail.notice}
        projectName={projectName} imageApi={{ preview: attachments.preview }} />
      <RecordTailUploadsView files={detail.files} images={detail.images} watermark={detail.watermark} api={attachments} />
      {detail.status === "returned" && detail.returnReason !== null && (
        <p role="alert" className="rounded-lg bg-tone-rose-bg px-3 py-2 ly-footnote text-tone-rose-fg">
          退回原因：{detail.returnReason}
        </p>
      )}
    </>
  )
}
