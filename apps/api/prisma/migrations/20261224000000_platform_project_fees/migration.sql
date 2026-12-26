BEGIN;
-- 申请、最近核准的使用费与累计实收分别保存。历史项目没有凭证时不推算核准额或实收。
ALTER TABLE projects
  ADD COLUMN review_version uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN awaiting_company boolean NOT NULL DEFAULT false,
  ADD COLUMN approved_cost numeric(12,2) CHECK (approved_cost >= 0),
  ADD COLUMN fee_per_day numeric(12,2) CHECK (fee_per_day >= 0),
  ADD COLUMN collected_fee numeric(12,2) CHECK (collected_fee >= 0),
  ADD CONSTRAINT projects_offer_state CHECK (NOT awaiting_company OR status = 'negotiating');

CREATE TABLE project_fee_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('platform_offer', 'company_offer', 'approved', 'billing')),
  amount numeric(12,2) CHECK (amount >= 0),
  previous_amount numeric(12,2) CHECK (previous_amount >= 0),
  fee_per_day numeric(12,2) CHECK (fee_per_day >= 0),
  note text CHECK (char_length(note) <= 300),
  actor_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id,id) ON DELETE CASCADE,
  CHECK (kind = 'approved' OR amount IS NOT NULL OR (kind = 'billing' AND fee_per_day IS NOT NULL))
);
CREATE INDEX project_fee_records_history ON project_fee_records (tenant_id, project_id, created_at DESC);

-- 切换状态、修改价格或更换报价后，旧弹窗不能再确认本项目，即使项目已经重新回到原状态。
CREATE FUNCTION rotate_project_review_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.review_version := gen_random_uuid();
  IF OLD.status = 'closed' AND NEW.status = 'pending_approval' THEN
    NEW.apply_cost := NEW.cost;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_review_version_change
  BEFORE UPDATE OF status, cost, apply_cost, awaiting_company, fee_per_day, collected_fee ON projects
  FOR EACH ROW EXECUTE FUNCTION rotate_project_review_version();
COMMIT;
