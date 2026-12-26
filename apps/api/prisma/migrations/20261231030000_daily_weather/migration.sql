-- 定时获取不冒用项目成员身份，已有记录保留原填写人。
ALTER TABLE project_weather
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ADD COLUMN forecast_attributions TEXT[];

-- 只保留项目当天的天气查询点，不记录定位人或历史轨迹。
CREATE TABLE project_weather_locations (
  tenant_id UUID NOT NULL,
  project_id UUID NOT NULL,
  record_date DATE NOT NULL,
  latitude NUMERIC(4,2) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude NUMERIC(5,2) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  automatic_started BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (tenant_id, project_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects (tenant_id, id) ON DELETE CASCADE
);
