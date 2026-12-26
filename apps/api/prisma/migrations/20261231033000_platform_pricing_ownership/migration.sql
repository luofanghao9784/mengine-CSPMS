BEGIN;
SET LOCAL lock_timeout = '5s';

-- 保留已有核准金额。公司改价需再次确认，即使最终仍按原价计费。
ALTER TABLE projects ADD COLUMN price_review_required boolean NOT NULL DEFAULT false;
UPDATE projects SET price_review_required = true
WHERE approved_cost IS NOT NULL AND cost IS DISTINCT FROM approved_cost;

-- 交接记录独立保留，后续删除成员不会丢失交接时的身份。
CREATE TABLE tenant_owner_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  from_member_id uuid NOT NULL,
  to_member_id uuid NOT NULL,
  from_user_id uuid NOT NULL,
  to_user_id uuid NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  from_name text NOT NULL,
  to_name text NOT NULL,
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (from_member_id <> to_member_id AND from_user_id <> to_user_id)
);
CREATE INDEX tenant_owner_transfers_history ON tenant_owner_transfers (tenant_id, created_at DESC);
COMMIT;
