BEGIN;
SET LOCAL lock_timeout = '5s';

-- 取消立项审批后，一次性启用存量待审批项目。保留原费用和历史记录，不生成审批意见。
UPDATE projects
SET status = 'in_progress'
WHERE status = 'pending_approval';

COMMIT;
