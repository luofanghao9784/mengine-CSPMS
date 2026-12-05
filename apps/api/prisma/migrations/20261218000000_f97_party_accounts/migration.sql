-- F-97-1（CSP-278）：参建单位账号化的数据底座（仅新增存储，不加接口、不加界面）。
--
-- 1) tenant_members.party_access SMALLINT NULL：外部单位联系人账号的访问位
--    （1=首页、2=资料归档、4=事件提醒，按位或，0–7）。NULL 表示「历史账号，沿用
--    原外部角色全部只读权限」，与明确的 0（零权限）区分。
-- 2) tenant_members.deleted_at TIMESTAMPTZ NULL：外部联系人软删时间；CHECK 要求
--    非空时 kind='external' 且 is_active=false。员工（staff）停用仍用 is_active=false。
-- 3) parties.deleted_at TIMESTAMPTZ NULL：单位软删时间；CHECK 要求非空时 is_active=false。
-- 4) parties.region_codes TEXT[] NULL：主管部门地区路径（省/市/区行政区划代码，1–3 级）；
--    CHECK 要求非空时 type='authority' 且 cardinality 在 1–3。level 不落库，由 F-97-10
--    按路径长度导出；旧 parties.region 自由文本原样保留，不解析、不猜。
--
-- 不改既有列、原唯一键（含 parties_tenant_type_name_key）、原外键、触发器与角色种子；
-- 旧应用合并后照常读写，业务代码本任务不读写这些新列，既有行新列全为 NULL。
--
-- 手工回滚（只回滚本迁移新增的约束与列，不丢失其他业务数据）：
--   ALTER TABLE tenant_members
--     DROP CONSTRAINT IF EXISTS tenant_members_party_access_check,
--     DROP CONSTRAINT IF EXISTS tenant_members_deleted_at_check;
--   ALTER TABLE tenant_members
--     DROP COLUMN IF EXISTS party_access,
--     DROP COLUMN IF EXISTS deleted_at;
--   ALTER TABLE parties
--     DROP CONSTRAINT IF EXISTS parties_deleted_at_check,
--     DROP CONSTRAINT IF EXISTS parties_region_codes_check;
--   ALTER TABLE parties
--     DROP COLUMN IF EXISTS deleted_at,
--     DROP COLUMN IF EXISTS region_codes;
--
-- **直接回滚的数据后果**：若已经有单位/外部联系人被软删（deleted_at 非空）或访问位
-- 被收窄（party_access 非空），直接删除这些列会让被软删的单位/账号「复活」，并让外部
-- 账号回到原外部角色的全部只读权限（扩权）。回滚前必须先确认新列全为 NULL；有数据时
-- 先离线保留需要的信息或由业务侧确认处理，不能直接丢列：
--   SELECT count(*) AS tenant_members_with_new_data
--   FROM tenant_members
--   WHERE party_access IS NOT NULL OR deleted_at IS NOT NULL;
--   SELECT count(*) AS parties_with_new_data
--   FROM parties
--   WHERE deleted_at IS NOT NULL OR region_codes IS NOT NULL;
-- 只有两条都为 0 时，才可按上面的 SQL 直接回滚。
--
-- 回滚**不处理也不应手工删除** `_prisma_migrations` 里本迁移的记录（理由同 F-96g2）；
-- 回滚后如需恢复这些列，重新执行本文件即可。
--
-- 迁移可重复执行（ADD COLUMN / ADD CONSTRAINT 均判存在性），空库可重放。

BEGIN;

ALTER TABLE tenant_members
  ADD COLUMN IF NOT EXISTS party_access SMALLINT;

ALTER TABLE tenant_members
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE parties
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE parties
  ADD COLUMN IF NOT EXISTS region_codes TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tenant_members_party_access_check'
      AND conrelid = 'tenant_members'::regclass
  ) THEN
    ALTER TABLE tenant_members
      ADD CONSTRAINT tenant_members_party_access_check
      CHECK (party_access IS NULL OR (kind = 'external' AND party_access BETWEEN 0 AND 7));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tenant_members_deleted_at_check'
      AND conrelid = 'tenant_members'::regclass
  ) THEN
    ALTER TABLE tenant_members
      ADD CONSTRAINT tenant_members_deleted_at_check
      CHECK (deleted_at IS NULL OR (kind = 'external' AND is_active = FALSE));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'parties_deleted_at_check'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE parties
      ADD CONSTRAINT parties_deleted_at_check
      CHECK (deleted_at IS NULL OR is_active = FALSE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'parties_region_codes_check'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE parties
      ADD CONSTRAINT parties_region_codes_check
      CHECK (region_codes IS NULL OR (type = 'authority' AND cardinality(region_codes) BETWEEN 1 AND 3));
  END IF;
END;
$$;

COMMENT ON COLUMN tenant_members.party_access
  IS '外部联系人访问位掩码（1 首页/2 资料归档/4 事件提醒，0–7；NULL=历史账号沿用原权限）';
COMMENT ON COLUMN tenant_members.deleted_at
  IS '外部联系人软删时间（非空时 kind=external 且 is_active=false）';
COMMENT ON COLUMN parties.deleted_at
  IS '单位软删时间（非空时 is_active=false）';
COMMENT ON COLUMN parties.region_codes
  IS '主管部门地区路径（省/市/区行政区划代码，1–3 级）；level 由路径长度导出';

COMMIT;