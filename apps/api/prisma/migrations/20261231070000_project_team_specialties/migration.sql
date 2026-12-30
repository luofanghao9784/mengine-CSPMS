-- 独立保存项目专业，尚未关联区域的专业不产生分工或缺口。
CREATE TABLE project_team_specialties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 24),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX project_team_active_specialty ON project_team_specialties (tenant_id, project_id, name)
  WHERE ended_at IS NULL;

-- 按首次启用时间导入，每个项目内的同名专业只保留一项，原范围与分工 ID 不变。
INSERT INTO project_team_specialties (tenant_id, project_id, name, created_at)
SELECT tenant_id, project_id, specialty, min(created_at)
FROM project_team_scopes WHERE ended_at IS NULL
GROUP BY tenant_id, project_id, specialty;
