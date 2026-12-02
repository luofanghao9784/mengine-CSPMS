-- F-89 平台项目审批队列与全系统项目：费用字段、平台审批事件、转换表补一条直达进行中。
--
-- 1) projects 增加 cost / apply_cost / apply_remark。立达平台审批队列与详情要展示
--    「收费 / 当前费用 / 申请费用 / 项目信息（remark）」，现模型没有这些字段；
--    这里只做增量字段，不另造一套 approval 表。公司侧的费用录入口归公司级任务。
-- 2) project_status_events 允许平台管理员作为操作者：actor_scope = 'platform' 时
--    actor_user_id 必填、actor_member_id 为空；公司侧仍是 actor_scope = 'tenant'。
-- 3) 平台「同意」把待审批项目直接批到进行中，按立达「待审批 → 商议中 / 进行中」
--    在转换表补一行 pending_approval → in_progress；状态仍由状态流转服务按转换表改，
--    不绕过转换表硬改 status。
-- 4) 立项审批改由平台执行：移除公司管理员角色的 project.approve 授权，
--    权限点本身保留（状态转换表仍以它记录所需权限）。
--
-- 回滚（按反序执行）：
--   INSERT INTO role_permissions (role_id, permission_code, scope)
--     SELECT id, 'project.approve', 'tenant' FROM roles
--     WHERE code = 'company_admin' AND scope = 'tenant'
--     ON CONFLICT DO NOTHING;
--   DELETE FROM project_status_transitions
--     WHERE from_status = 'pending_approval' AND to_status = 'in_progress';
--   DELETE FROM project_status_events WHERE actor_scope = 'platform';
--   ALTER TABLE project_status_events DROP CONSTRAINT IF EXISTS project_status_events_actor_presence_check;
--   ALTER TABLE project_status_events DROP CONSTRAINT IF EXISTS project_status_events_actor_scope_check;
--   ALTER TABLE project_status_events DROP COLUMN IF EXISTS actor_user_id;
--   ALTER TABLE project_status_events DROP COLUMN IF EXISTS actor_scope;
--   ALTER TABLE project_status_events ALTER COLUMN actor_member_id SET NOT NULL;
--   ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_apply_cost_nonneg_check;
--   ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_apply_remark_len_check;
--   ALTER TABLE projects DROP COLUMN IF EXISTS apply_cost;
--   ALTER TABLE projects DROP COLUMN IF EXISTS apply_remark;
--   ALTER TABLE projects DROP COLUMN IF EXISTS cost;

BEGIN;

-- ---------------------------------------------------------------------------
-- projects：费用与申请说明（立达字段名 cost / apply_cost / remark 对齐）
-- ---------------------------------------------------------------------------
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS cost NUMERIC(12, 2);
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS apply_cost NUMERIC(12, 2);
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS apply_remark TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_cost_nonneg_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_cost_nonneg_check CHECK (cost IS NULL OR cost >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_apply_cost_nonneg_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_apply_cost_nonneg_check CHECK (apply_cost IS NULL OR apply_cost >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_apply_remark_len_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_apply_remark_len_check CHECK (
        apply_remark IS NULL OR char_length(apply_remark) <= 1000
      );
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- project_status_events：平台管理员操作者
-- ---------------------------------------------------------------------------
ALTER TABLE project_status_events
  ALTER COLUMN actor_member_id DROP NOT NULL;
ALTER TABLE project_status_events
  ADD COLUMN IF NOT EXISTS actor_user_id UUID REFERENCES users (id);
ALTER TABLE project_status_events
  ADD COLUMN IF NOT EXISTS actor_scope TEXT NOT NULL DEFAULT 'tenant';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'project_status_events_actor_scope_check'
  ) THEN
    ALTER TABLE project_status_events
      ADD CONSTRAINT project_status_events_actor_scope_check CHECK (
        actor_scope IN ('tenant', 'platform')
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'project_status_events_actor_presence_check'
  ) THEN
    ALTER TABLE project_status_events
      ADD CONSTRAINT project_status_events_actor_presence_check CHECK (
        (actor_scope = 'tenant' AND actor_member_id IS NOT NULL AND actor_user_id IS NULL)
        OR (actor_scope = 'platform' AND actor_member_id IS NULL AND actor_user_id IS NOT NULL)
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS project_status_events_actor_user_idx
  ON project_status_events (actor_user_id);

-- ---------------------------------------------------------------------------
-- 转换表：待审批 → 进行中（平台「同意」立项）
-- ---------------------------------------------------------------------------
INSERT INTO project_status_transitions (from_status, to_status, permission_code, scope)
VALUES ('pending_approval', 'in_progress', 'project.approve', 'tenant')
ON CONFLICT (from_status, to_status) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 公司管理员不再持有 project.approve（立项审批由平台执行）
-- ---------------------------------------------------------------------------
DELETE FROM role_permissions rp
USING roles r
WHERE rp.role_id = r.id
  AND r.code = 'company_admin'
  AND r.scope = 'tenant'
  AND rp.permission_code = 'project.approve'
  AND rp.scope = 'tenant';

COMMIT;