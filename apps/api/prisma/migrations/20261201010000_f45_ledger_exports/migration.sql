-- F-45：台账导出记录表。
--
-- 只记「某项目某台账被导出过一次」，用于台账卡的「下载量」；
-- 不存导出内容，台账明细仍从 daily_records 实时汇总，不复制业务数据。
-- 迁移可重复执行（表不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS ledger_exports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  ledger_code TEXT NOT NULL,
  exported_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_exports_ledger_code_check CHECK (
    char_length(ledger_code) BETWEEN 1 AND 64
  ),
  CONSTRAINT ledger_exports_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS ledger_exports_tenant_id_id_key
  ON ledger_exports (tenant_id, id);

CREATE INDEX IF NOT EXISTS ledger_exports_project_ledger_idx
  ON ledger_exports (tenant_id, project_id, ledger_code);

COMMIT;