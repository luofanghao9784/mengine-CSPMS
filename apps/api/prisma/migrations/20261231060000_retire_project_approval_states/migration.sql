BEGIN;
SET LOCAL lock_timeout = '5s';

-- 在原转换规则仍有效时启用存量项目，同时结束旧报价等待。保留报价、核价和收款流水。
LOCK TABLE projects IN ACCESS EXCLUSIVE MODE;
UPDATE projects
SET status = 'in_progress', awaiting_company = false
WHERE status IN ('pending_approval', 'negotiating');

-- 只修正内置演示数据中包含旧状态的默认名称，用户改过的名称不动。
UPDATE projects SET name = '测试-项目二（演示）'
WHERE code = 'DEMO-A-02' AND name = '测试-项目商议中（演示）';
UPDATE projects SET name = '测试-项目三（演示）'
WHERE code = 'DEMO-A-03' AND name = '测试-项目待审批（演示）';

DELETE FROM project_status_transitions
WHERE from_status IN ('pending_approval', 'negotiating')
   OR to_status IN ('pending_approval', 'negotiating');

ALTER TABLE project_status_transitions
  DROP CONSTRAINT project_status_transitions_from_check,
  DROP CONSTRAINT project_status_transitions_to_check,
  ADD CONSTRAINT project_status_transitions_from_check CHECK (from_status IN ('in_progress', 'closing', 'closed')),
  ADD CONSTRAINT project_status_transitions_to_check CHECK (to_status IN ('in_progress', 'closing', 'closed'));

DROP TRIGGER project_review_version_change ON projects;
ALTER TABLE projects
  ALTER COLUMN status SET DEFAULT 'in_progress',
  DROP CONSTRAINT projects_status_check,
  ADD CONSTRAINT projects_status_check CHECK (status IN ('in_progress', 'closing', 'closed')),
  DROP COLUMN awaiting_company;

CREATE OR REPLACE FUNCTION enforce_project_insert_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'projects: 新建项目状态必须是进行中' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rotate_project_review_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.review_version := gen_random_uuid();
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_review_version_change
  BEFORE UPDATE OF status, cost, apply_cost, fee_per_day, collected_fee ON projects
  FOR EACH ROW EXECUTE FUNCTION rotate_project_review_version();

-- 原始审计事件只读保留，新增事件不允许写入旧状态。
ALTER TABLE project_status_events
  ADD CONSTRAINT project_status_events_current_check CHECK (
    from_status IN ('in_progress', 'closing', 'closed')
    AND to_status IN ('in_progress', 'closing', 'closed')
  ) NOT VALID;

-- 旧的立项和议价不再形成状态变化。历史重启按「已结束 → 进行中」呈现。
CREATE VIEW project_lifecycle_events WITH (security_invoker = true) AS
SELECT id, tenant_id, project_id, from_status,
       CASE WHEN to_status IN ('pending_approval', 'negotiating') THEN 'in_progress'
            ELSE to_status END AS to_status,
       actor_member_id, actor_user_id, actor_scope, reason, at
FROM project_status_events
WHERE from_status IN ('in_progress', 'closing', 'closed');

COMMIT;
