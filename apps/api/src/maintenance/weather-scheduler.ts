import type { Db } from '../data/db.ts';
import { localDateInUtc8 } from '../data/project-home.ts';
import { refreshProjectWeather, weatherTime } from '../data/project-weather.ts';
import { errorNameOf } from '../db/cleanup-common.ts';
import type { AppLogger } from '../logging.ts';

// 未登录的项目没有当天的定位，等首次进入项目时补取，不使用昨天的坐标。
export function startWeatherScheduler(db: Db, logger: AppLogger) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let running: Promise<void> | undefined;

  async function run() {
    const date = localDateInUtc8();
    try {
      await db.query('DELETE FROM project_weather_locations WHERE record_date < $1', [date]);
      if (Date.now() < weatherTime(date)) return;
      const projects = await db.query<{ tenantId: string; projectId: string }>(
        `SELECT l.tenant_id AS "tenantId", l.project_id AS "projectId"
         FROM project_weather_locations l
         JOIN projects p ON p.tenant_id=l.tenant_id AND p.id=l.project_id
         JOIN tenants t ON t.id=l.tenant_id AND t.is_active
         WHERE l.record_date=$1 AND NOT l.automatic_started AND p.status IN ('in_progress','closing')
           AND NOT EXISTS (SELECT 1 FROM project_weather w
             WHERE w.tenant_id=l.tenant_id AND w.project_id=l.project_id AND w.record_date=$1)`, [date]);
      for (const project of projects.rows) {
        if (stopped || date !== localDateInUtc8()) break;
        try {
          const failure = await refreshProjectWeather(db, project, { date });
          if (failure) logger.warn({ reason: failure.message }, '自动获取天气失败');
        } catch (error) {
          logger.error({ errorName: errorNameOf(error) }, '项目天气更新失败');
        }
      }
    } catch (error) {
      logger.error({ errorName: errorNameOf(error) }, '天气定时任务执行失败');
    }
  }

  function tick() {
    const now = Date.now();
    const six = weatherTime(localDateInUtc8(new Date(now)));
    // 北京时间零点清理上日坐标，六点领取当日任务。
    const next = six > now ? six : six + 18 * 60 * 60 * 1000;
    timer = setTimeout(tick, next - now);
    timer.unref();
    running = run();
  }
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
