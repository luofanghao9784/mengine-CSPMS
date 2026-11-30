-- F-64 通知单 / 工作联系单「上传图片」的暂存与转正底座。
--
-- 上传时先落一条 claimed_at IS NULL 的暂存行（file_name/storage_key 等由服务端生成），
-- 保存记录时在同一事务里把暂存行转正并填上 daily_record_id / notice_contact_form_id；
-- 单据选「否」、删除记录、去掉图片时随外键级联删除。超过 24 小时仍未转正的暂存行
-- 由 `record:cleanup-uploads` 命令清理，物理文件不在此表。
--
-- `record_attachments` 为第二波 F-65 记录尾部文件/图片复用，本任务只开放
-- contact_form_image / notice_image 两个槽位；F-65 会在自己的迁移里放宽槽位 CHECK。
-- 迁移可重复执行（表/索引/约束先存在判断），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS record_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  daily_record_id UUID,
  notice_contact_form_id UUID,
  -- 本任务只允许两张单据的图片槽位。
  slot TEXT NOT NULL,
  -- 用户文件名只存库，不参与服务器存储路径。
  file_name TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  uploaded_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- NULL = 暂存未保存；非空 = 已随单据转正。
  claimed_at TIMESTAMPTZ,
  CONSTRAINT record_attachments_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT record_attachments_record_fkey
    FOREIGN KEY (tenant_id, daily_record_id)
    REFERENCES daily_records (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT record_attachments_notice_form_fkey
    FOREIGN KEY (tenant_id, notice_contact_form_id)
    REFERENCES notice_contact_forms (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT record_attachments_slot_check CHECK (
    slot IN ('contact_form_image', 'notice_image')
  ),
  CONSTRAINT record_attachments_file_name_check CHECK (
    char_length(btrim(file_name)) BETWEEN 1 AND 255
  ),
  CONSTRAINT record_attachments_size_check CHECK (
    size_bytes > 0
  ),
  CONSTRAINT record_attachments_sha256_check CHECK (
    sha256 ~ '^[0-9a-f]{64}$'
  ),
  -- 暂存行不能带归属；单据图片转正后必须同时有记录与单据。
  -- 其它槽位由 F-65 自行约定，这里不限制。
  CONSTRAINT record_attachments_claim_check CHECK (
    (
      claimed_at IS NULL
      AND daily_record_id IS NULL
      AND notice_contact_form_id IS NULL
    )
    OR (
      claimed_at IS NOT NULL
      AND (
        slot NOT IN ('contact_form_image', 'notice_image')
        OR (daily_record_id IS NOT NULL AND notice_contact_form_id IS NOT NULL)
      )
    )
  )
);

CREATE INDEX IF NOT EXISTS record_attachments_notice_form_idx
  ON record_attachments (tenant_id, notice_contact_form_id);

CREATE INDEX IF NOT EXISTS record_attachments_record_idx
  ON record_attachments (tenant_id, daily_record_id);

-- 暂存清理：只扫描未转正的行。
CREATE INDEX IF NOT EXISTS record_attachments_staging_idx
  ON record_attachments (claimed_at, created_at)
  WHERE claimed_at IS NULL;

COMMIT;