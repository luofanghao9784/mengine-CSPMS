-- 公司负责派驻和正式岗位。项目只保存需要覆盖的范围及每次具体分工。
CREATE TABLE project_team_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  UNIQUE (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX project_team_area_name ON project_team_areas (tenant_id, project_id, name)
  WHERE ended_at IS NULL;

CREATE TABLE project_team_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  area_id uuid NOT NULL,
  specialty text NOT NULL CHECK (length(btrim(specialty)) BETWEEN 1 AND 24),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  UNIQUE (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, area_id)
    REFERENCES project_team_areas (tenant_id, project_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX project_team_specialty ON project_team_scopes (area_id, specialty)
  WHERE ended_at IS NULL;

-- 组合外键同时限制项目和公司，避免把另一个项目的任职写入分工。
CREATE UNIQUE INDEX project_members_team_ref ON project_members (tenant_id, project_id, id);
CREATE TABLE project_team_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  scope_id uuid NOT NULL,
  project_member_id uuid NOT NULL,
  duty text NOT NULL CHECK (duty IN ('lead', 'assist')),
  name_at_start text NOT NULL,
  position_at_start text NOT NULL,
  assigned_by uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  FOREIGN KEY (tenant_id, project_id, scope_id)
    REFERENCES project_team_scopes (tenant_id, project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id, project_member_id)
    REFERENCES project_members (tenant_id, project_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX project_team_one_lead ON project_team_assignments (scope_id)
  WHERE duty = 'lead' AND ended_at IS NULL;
CREATE UNIQUE INDEX project_team_one_duty ON project_team_assignments (scope_id, project_member_id)
  WHERE ended_at IS NULL;
CREATE INDEX project_team_current_member ON project_team_assignments (tenant_id, project_id, project_member_id)
  WHERE ended_at IS NULL;

-- 调出、移出、成员停用、总监更换均结束原任职。即使重新派入时复用同一行，也不能恢复旧分工。
CREATE FUNCTION end_project_team_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE project_team_assignments SET ended_at = clock_timestamp()
    WHERE tenant_id = OLD.tenant_id AND project_id = OLD.project_id
      AND project_member_id = OLD.id AND ended_at IS NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_team_end_membership AFTER UPDATE OF is_active ON project_members
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
  EXECUTE FUNCTION end_project_team_assignments();

-- 项目结束时按当时的有效名单和分工留存快照，后续停用人员不改写历史。
CREATE TABLE project_team_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  content jsonb NOT NULL,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX project_team_snapshots_recent ON project_team_snapshots (tenant_id, project_id, captured_at DESC);
