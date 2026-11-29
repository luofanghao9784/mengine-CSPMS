-- F-36：参建单位补充联系人、备注与启用状态，并约束同租户同类型的单位名称唯一。

BEGIN;

ALTER TABLE parties
  ADD COLUMN IF NOT EXISTS contact_name TEXT,
  ADD COLUMN IF NOT EXISTS contact_phone TEXT,
  ADD COLUMN IF NOT EXISTS remark TEXT,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

-- 演示种子与既有用例里的单位名称在各租户内均不重复，可以安全加唯一索引。
CREATE UNIQUE INDEX IF NOT EXISTS parties_tenant_type_name_key
  ON parties (tenant_id, type, name);

COMMIT;