-- F-51：公司级施工人员花名册（与立达「施工人员管理」对齐）。
--
-- 字段按立达员工信息映射：姓名、性别、身份证后六位、籍贯、进场/出场时间、
-- 手机号、所属单位、工作项目、工种（列表显示为「人员岗位」）、
-- 是否农民工、是否拖欠工资、是否签订合同。
-- 所属单位与工作项目用复合外键绑定同公司，跨公司一律写不进库。
-- 迁移可重复执行（表/索引/触发器不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS construction_workers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  gender TEXT,
  id_card_last6 TEXT,
  hometown TEXT,
  entry_time DATE,
  screen_time DATE,
  tel TEXT,
  party_id UUID,
  project_id UUID,
  position TEXT,
  is_migrant_worker BOOLEAN NOT NULL DEFAULT FALSE,
  is_unpaid_wages BOOLEAN NOT NULL DEFAULT FALSE,
  is_sign_a_contract BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT construction_workers_name_check
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 50),
  CONSTRAINT construction_workers_gender_check
    CHECK (gender IS NULL OR gender IN ('male', 'female')),
  CONSTRAINT construction_workers_id_card_last6_check
    CHECK (id_card_last6 IS NULL OR id_card_last6 ~ '^[0-9]{6}$'),
  CONSTRAINT construction_workers_tel_check
    CHECK (tel IS NULL OR tel ~ '^[0-9]{11}$'),
  CONSTRAINT construction_workers_date_order_check
    CHECK (screen_time IS NULL OR entry_time IS NULL OR screen_time >= entry_time),
  CONSTRAINT construction_workers_party_fkey
    FOREIGN KEY (tenant_id, party_id) REFERENCES parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT construction_workers_project_fkey
    FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS construction_workers_tenant_id_id_key
  ON construction_workers (tenant_id, id);

CREATE INDEX IF NOT EXISTS construction_workers_tenant_created_idx
  ON construction_workers (tenant_id, created_at DESC, id DESC);

DROP TRIGGER IF EXISTS construction_workers_set_updated_at ON construction_workers;
CREATE TRIGGER construction_workers_set_updated_at
  BEFORE UPDATE ON construction_workers
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;