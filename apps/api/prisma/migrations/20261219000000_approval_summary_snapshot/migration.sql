-- 只对新决定记录审批时可见的摘要，历史数据无法从当前版本可靠还原。
ALTER TABLE approval_logs ADD COLUMN summary_snapshot TEXT;
