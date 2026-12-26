BEGIN;
-- 只留存转场前的在场区间。当前安排仍以施工人员花名册为准，出场日不计在场。
CREATE TABLE worker_project_periods (
  tenant_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  project_id uuid NOT NULL,
  entered_on date NOT NULL,
  left_on date NOT NULL,
  PRIMARY KEY (tenant_id, worker_id, entered_on),
  FOREIGN KEY (tenant_id, worker_id) REFERENCES construction_workers(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id) ON DELETE CASCADE,
  CHECK (left_on > entered_on)
);
CREATE INDEX worker_project_periods_by_project
  ON worker_project_periods (tenant_id, project_id, left_on);
COMMIT;
