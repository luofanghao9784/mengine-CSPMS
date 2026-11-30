-- F-54：项目首页（工程管理-数据看板）。
--
-- project_profiles：每个项目一行，保存立达「工程概况表」的一般情况字段与分部项目工程情况；
-- 工程名称取 projects.name、监理单位取本公司名称，二者不落库。
-- project_weather：每个项目每天一条天气记录，天气枚举与立达 10 个选项一致。
-- 迁移可重复执行（表/索引不存在才建），不写死任何角色名，表权限依赖建库时的默认授权。

BEGIN;

CREATE TABLE IF NOT EXISTS project_profiles (
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  construction_unit TEXT,
  agent_construction_unit TEXT,
  construction_purpose INTEGER,
  design_unit TEXT,
  construction_site TEXT,
  survey_unit TEXT,
  general_construction_unit TEXT,
  audit_unit TEXT,
  total_investment_scale TEXT,
  testing_unit TEXT,
  building_installation_investment TEXT,
  building_unit TEXT,
  provisional_sum TEXT,
  start_time TEXT,
  end_time TEXT,
  structural_type TEXT,
  basic_type TEXT,
  number_of_layers TEXT,
  building_height TEXT,
  floor_area TEXT,
  underground_area TEXT,
  civil_air_defense_level TEXT,
  seismic_fortification_category TEXT,
  subpart_projects JSONB NOT NULL DEFAULT '[]'::jsonb,
  physical_progress_ratio NUMERIC(5, 2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT project_profiles_pkey PRIMARY KEY (tenant_id, project_id),
  CONSTRAINT project_profiles_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  -- 建设用途：立达 0 工业、1 住宅、2 公建、3 市政。
  CONSTRAINT project_profiles_purpose_check
    CHECK (construction_purpose IS NULL OR construction_purpose BETWEEN 0 AND 3),
  CONSTRAINT project_profiles_subparts_array_check
    CHECK (jsonb_typeof(subpart_projects) = 'array'),
  CONSTRAINT project_profiles_ratio_check
    CHECK (
      physical_progress_ratio IS NULL
      OR (physical_progress_ratio >= 0 AND physical_progress_ratio <= 100)
    )
);

DROP TRIGGER IF EXISTS project_profiles_set_updated_at ON project_profiles;
CREATE TRIGGER project_profiles_set_updated_at
  BEFORE UPDATE ON project_profiles
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS project_weather (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  project_id UUID NOT NULL,
  record_date DATE NOT NULL,
  weather TEXT NOT NULL,
  wind_power INTEGER NOT NULL,
  maximum_temperature NUMERIC(5, 1) NOT NULL,
  minimum_temperature NUMERIC(5, 1) NOT NULL,
  created_by_user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT project_weather_project_fkey
    FOREIGN KEY (tenant_id, project_id)
    REFERENCES projects (tenant_id, id) ON DELETE CASCADE,
  -- 天气选项与立达前端一致，顺序即显示顺序。
  CONSTRAINT project_weather_weather_check CHECK (
    weather IN ('晴', '阴', '小雨', '中雨', '大雨', '雨夹雪', '冰雹', '小雪', '大雪', '凝冻')
  ),
  -- 风力按蒲福风级 0～17 级（我方口径；立达只给出单位「级」）。
  CONSTRAINT project_weather_wind_power_check CHECK (wind_power BETWEEN 0 AND 17)
);

CREATE UNIQUE INDEX IF NOT EXISTS project_weather_tenant_project_date_key
  ON project_weather (tenant_id, project_id, record_date);

CREATE INDEX IF NOT EXISTS project_weather_project_date_idx
  ON project_weather (tenant_id, project_id, record_date DESC, id);

DROP TRIGGER IF EXISTS project_weather_set_updated_at ON project_weather;
CREATE TRIGGER project_weather_set_updated_at
  BEFORE UPDATE ON project_weather
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

COMMIT;