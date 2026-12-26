import type { ProjectScope } from '../permissions/scope.ts';
import type { Db } from './db.ts';
import { findWeatherByDate, localDateInUtc8, writeProjectHome } from './project-home.ts';
import { recordIncident } from './platform-operations.ts';
import { dailyForecast } from './qweather.ts';

type WeatherScope = Pick<ProjectScope, 'tenantId' | 'projectId'>;
type WeatherPoint = { latitude: number; longitude: number };

export function weatherTime(date: string): number {
  return Date.parse(date + 'T06:00:00+08:00');
}

// 数据库决定当天的位置和自动获取次数。两端同时进入时，等正在获取的预报落库后再读。
const pendingForecasts = new Map<string, ReturnType<typeof fetchAndSaveForecast>>();

function forecastKey(scope: WeatherScope, date: string) {
  return [scope.tenantId, scope.projectId, date].join(':');
}

export async function readProjectWeather(db: Db, scope: ProjectScope, date: string) {
  const result = await db.query(
    'SELECT 1 FROM project_weather_locations WHERE tenant_id=$1 AND project_id=$2 AND record_date=$3',
    [scope.tenantId, scope.projectId, date],
  );
  const located = result.rows.length > 0;
  if (located) await pendingForecasts.get(forecastKey(scope, date));
  const record = await findWeatherByDate(db, scope, date);
  return { located, record };
}

interface WeatherRequest {
  date: string;
  location?: WeatherPoint | undefined;
  manualUserId?: string | undefined;
}

// 同一项目跨设备只接受当天第一个有效定位。只向天气服务传两位小数的坐标。
export async function refreshProjectWeather(db: Db, scope: WeatherScope, input: WeatherRequest) {
  const { date, location, manualUserId } = input;
  const keys = [scope.tenantId, scope.projectId, date];
  const point = await writeProjectHome(db, scope, async (tx) => {
    if (date !== localDateInUtc8()) return { message: '日期已变更，请重新更新天气' };
    if (location) {
      await tx.query(
        `INSERT INTO project_weather_locations (tenant_id, project_id, record_date, latitude, longitude)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, project_id) DO UPDATE SET
           record_date=EXCLUDED.record_date, latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude,
           automatic_started=false
         WHERE project_weather_locations.record_date < EXCLUDED.record_date`,
        [...keys, location.latitude.toFixed(2), location.longitude.toFixed(2)],
      );
    }
    if (!manualUserId) {
      if (Date.now() < weatherTime(date)) return null;
      // 首次进入、定时器、重启补跑可能并发。一次领取，失败后仍允许主动更新。
      const claim = await tx.query(
        `UPDATE project_weather_locations SET automatic_started=true
         WHERE tenant_id=$1 AND project_id=$2 AND record_date=$3 AND NOT automatic_started
           AND NOT EXISTS (SELECT 1 FROM project_weather
             WHERE tenant_id=$1 AND project_id=$2 AND record_date=$3)`, keys);
      if (claim.rowCount !== 1) return null;
    }
    const result = await tx.query<WeatherPoint & { version: string | null; voided: boolean | null }>(
      `SELECT l.latitude::float8, l.longitude::float8, w.xmin::text AS version,
              w.ledger_void AS voided
       FROM project_weather_locations l
       LEFT JOIN project_weather w USING (tenant_id, project_id, record_date)
       WHERE l.tenant_id=$1 AND l.project_id=$2 AND l.record_date=$3
       ORDER BY w.ledger_void LIMIT 1`, keys);
    const row = result.rows[0];
    if (!row) return { message: '未取得今日定位，请允许定位后再更新' };
    if (row.voided) return { message: '今日天气已作废' };
    return row;
  });
  const key = forecastKey(scope, date);
  const pending = pendingForecasts.get(key);
  if (pending) return pending;
  if (!point || 'message' in point) return point;

  const request = fetchAndSaveForecast(db, scope, input, point);
  pendingForecasts.set(key, request);
  try {
    return await request;
  } finally {
    pendingForecasts.delete(key);
  }
}

async function fetchAndSaveForecast(
  db: Db,
  scope: WeatherScope,
  { date, manualUserId }: WeatherRequest,
  point: WeatherPoint & { version: string | null },
) {
  const keys = [scope.tenantId, scope.projectId, date];
  // 外部请求不占用项目行锁。用读取时的行版本防止迟到的预报覆盖期间的台账修订。
  const forecast = await dailyForecast({ latitude: point.latitude, longitude: point.longitude });
  if ('message' in forecast) {
    // 只登记实际请求预报失败，不把未授权定位或用户取消视作服务故障。
    await recordIncident(db, 'weather', '天气服务', scope.tenantId).catch(() => {
      process.emitWarning('天气服务异常登记失败');
    });
    return forecast;
  }
  return writeProjectHome(db, scope, async (tx) => {
    if (localDateInUtc8() !== date) return { message: '日期已变更，请重新更新天气' };
    const values = [...keys, forecast.weather, forecast.windPower, forecast.maximumTemperature,
      forecast.minimumTemperature, forecast.attributions];
    const result = point.version === null
      ? await tx.query(
        `INSERT INTO project_weather (tenant_id, project_id, record_date, weather, wind_power,
           maximum_temperature, minimum_temperature, forecast_attributions, created_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (tenant_id, project_id, record_date) WHERE NOT ledger_void DO NOTHING`,
        [...values, manualUserId ?? null])
      : await tx.query(
        `UPDATE project_weather SET weather=$4, wind_power=$5, maximum_temperature=$6,
           minimum_temperature=$7, forecast_attributions=$8
         WHERE tenant_id=$1 AND project_id=$2 AND record_date=$3 AND NOT ledger_void AND xmin::text=$9`,
        [...values, point.version]);
    if (!result.rowCount) return { message: '今日天气已变更，已保留最新记录' };
    return null;
  });
}
