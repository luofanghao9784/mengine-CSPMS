BEGIN;
SET LOCAL lock_timeout = '5s';

-- 预约复核与续期分开记录。只有登记续期会改变公司的实际服务期限。
ALTER TABLE tenant_service_events
  DROP CONSTRAINT tenant_service_events_action_check,
  ADD COLUMN review_on date,
  ADD CONSTRAINT tenant_service_events_action_check CHECK (
    action IN ('open','edit','activate','deactivate','renew','terminate','restore','retain','release','renewal_review')
  ),
  ADD CONSTRAINT tenant_service_review_date CHECK (
    (action='renewal_review') = (review_on IS NOT NULL) AND (action<>'renewal_review' OR reason IS NOT NULL)
  );

-- 普通交接没有授权依据。特殊接管单独记录核验依据，原有交接历史保持不变。
ALTER TABLE tenant_owner_transfers ADD COLUMN authorization_basis text
  CHECK (char_length(trim(authorization_basis)) BETWEEN 1 AND 300);
COMMIT;
