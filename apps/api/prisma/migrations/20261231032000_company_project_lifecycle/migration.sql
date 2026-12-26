BEGIN;
SET LOCAL lock_timeout = '5s';

-- 公司处理历史待启用项目，保留原有报价和费用记录。
UPDATE project_status_transitions
SET permission_code = 'company.project.manage'
WHERE from_status IN ('pending_approval', 'negotiating')
  AND to_status = 'in_progress' AND scope = 'tenant';

-- 重启直接恢复进行中，仍需原有的重启权限，结束审批规则不变。
INSERT INTO project_status_transitions (from_status, to_status, permission_code, scope)
VALUES ('closed', 'in_progress', 'project.reopen', 'tenant');

COMMIT;
