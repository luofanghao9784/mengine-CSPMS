-- F-56 每日记录公共尾部：工作联系单 / 通知单。
--
-- 每条每日记录最多一张工作联系单（kind = 'contact_form'）和一张通知单（kind = 'notice'），
-- 由唯一索引保证；单据随记录级联删除。审批状态本任务只写 pending，
-- F-59 的总监即时审批再改为 approved / rejected。
-- 迁移可重复执行（表/索引/触发器不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS notice_contact_forms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  daily_record_id UUID NOT NULL,
  kind TEXT NOT NULL,
  processing_time DATE,
  recipient TEXT,
  cc TEXT,
  reason TEXT,
  content TEXT,
  archive BOOLEAN NOT NULL DEFAULT FALSE,
  is_quality BOOLEAN NOT NULL DEFAULT FALSE,
  is_safety BOOLEAN NOT NULL DEFAULT FALSE,
  approval_status TEXT NOT NULL DEFAULT 'pending',
  created_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT notice_contact_forms_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT notice_contact_forms_record_fkey
    FOREIGN KEY (tenant_id, daily_record_id)
    REFERENCES daily_records (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT notice_contact_forms_kind_check CHECK (
    kind IN ('contact_form', 'notice')
  ),
  CONSTRAINT notice_contact_forms_approval_status_check CHECK (
    approval_status IN ('pending', 'approved', 'rejected')
  ),
  -- 文本长度沿用每日记录字段口径：普通文本 500，长文本 2000。
  CONSTRAINT notice_contact_forms_recipient_length_check CHECK (
    recipient IS NULL OR char_length(recipient) <= 500
  ),
  CONSTRAINT notice_contact_forms_cc_length_check CHECK (
    cc IS NULL OR char_length(cc) <= 500
  ),
  CONSTRAINT notice_contact_forms_reason_length_check CHECK (
    reason IS NULL OR char_length(reason) <= 2000
  ),
  CONSTRAINT notice_contact_forms_content_length_check CHECK (
    content IS NULL OR char_length(content) <= 2000
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS notice_contact_forms_record_kind_key
  ON notice_contact_forms (tenant_id, daily_record_id, kind);

CREATE INDEX IF NOT EXISTS notice_contact_forms_project_kind_idx
  ON notice_contact_forms (tenant_id, project_id, kind, created_at DESC);

DROP TRIGGER IF EXISTS notice_contact_forms_set_updated_at ON notice_contact_forms;
CREATE TRIGGER notice_contact_forms_set_updated_at
  BEFORE UPDATE ON notice_contact_forms
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;