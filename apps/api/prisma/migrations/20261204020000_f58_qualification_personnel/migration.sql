-- F-58：审查审核「施工人员管理」人员表。
--
-- 人员来源：人员资格审查记录首次从暂存变为已提交时，由应用层在同一事务里
-- 把该记录的「进场人员信息表」逐行写入本表（我方口径，立达后端规则未获取）。
-- 来源记录删除后人员保留，只把 source_record_id 置空。
--
-- 迁移可重复执行（表/索引/触发器不存在才建），不写死任何角色名，
-- 表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS qualification_personnel (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  source_record_id UUID,
  position TEXT,
  name TEXT NOT NULL,
  phone TEXT,
  id_card TEXT,
  cert_name TEXT,
  cert_no TEXT,
  valid_until DATE,
  handling_status TEXT,
  leave_time DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT qualification_personnel_name_check
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 50),
  CONSTRAINT qualification_personnel_id_card_check
    CHECK (id_card IS NULL OR id_card ~ '^([0-9]{15}|[0-9]{17}[0-9X])$'),
  CONSTRAINT qualification_personnel_project_fkey
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  -- 复合外键保证来源记录与人员同公司；删除记录时只置空来源列，人员保留。
  CONSTRAINT qualification_personnel_source_record_fkey
    FOREIGN KEY (tenant_id, source_record_id)
    REFERENCES daily_records (tenant_id, id)
    ON DELETE SET NULL (source_record_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS qualification_personnel_tenant_id_id_key
  ON qualification_personnel (tenant_id, id);

CREATE INDEX IF NOT EXISTS qualification_personnel_project_created_idx
  ON qualification_personnel (tenant_id, project_id, created_at, id);

CREATE INDEX IF NOT EXISTS qualification_personnel_source_record_idx
  ON qualification_personnel (tenant_id, source_record_id);

DROP TRIGGER IF EXISTS qualification_personnel_set_updated_at ON qualification_personnel;
CREATE TRIGGER qualification_personnel_set_updated_at
  BEFORE UPDATE ON qualification_personnel
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;