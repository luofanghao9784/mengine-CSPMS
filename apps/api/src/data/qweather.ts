import { sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { z } from 'zod';

import { FORECAST_CONDITIONS, WEATHER_OPTIONS, localDateInUtc8 } from './project-home.ts';

const temperature = z.object({
  value: z.number().min(-99.9).max(99.9),
  unit: z.literal('°C'),
});

const forecastSchema = z.object({
  metadata: z.object({ attributions: z.array(z.string()).default([]) }),
  days: z.array(z.object({
    forecastStartTime: z.string(),
    temperatureMax: temperature,
    temperatureMin: temperature,
    daytime: z.object({
      condition: z.object({ text: z.enum([...WEATHER_OPTIONS, ...FORECAST_CONDITIONS]) }),
      wind: z.object({ scale: z.number().int().min(0).max(17) }),
    }),
  })).length(1),
});

function encode(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export async function dailyForecast(point: { latitude: number; longitude: number }) {
  const host = process.env.QWEATHER_API_HOST?.trim().toLowerCase();
  const {
    QWEATHER_CREDENTIAL_ID: kid,
    QWEATHER_PROJECT_ID: sub,
    QWEATHER_DEVELOPER_ID: iss,
    QWEATHER_PRIVATE_KEY_FILE: keyFile,
  } = process.env;
  if (!host || !kid || !sub || !iss || !keyFile || !/^(?:[a-z0-9-]+\.)+qweatherapi\.com$/.test(host)) {
    return { message: '尚未配置和风天气。' };
  }

  const latitude = point.latitude.toFixed(2);
  const longitude = point.longitude.toFixed(2);
  const url = new URL(`https://${host}/weather/v1/daily/${latitude}/${longitude}`);
  url.searchParams.set('days', '1');
  url.searchParams.set('localTime', 'true');
  url.searchParams.set('lang', 'zh');
  try {
    const now = Math.floor(Date.now() / 1000);
    const payload = encode({ alg: 'EdDSA', kid }) + '.' + encode({ iss, sub, iat: now - 30, exp: now + 300 });
    const signature = sign(null, Buffer.from(payload), await readFile(keyFile)).toString('base64url');
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${payload}.${signature}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        return { message: '和风天气授权失败，请联系管理员。' };
      }
      return { message: '和风天气暂不可用，请重试。' };
    }

    const result = forecastSchema.safeParse(await response.json());
    const today = result.success ? result.data.days[0] : undefined;
    if (!result.success || !today || today.forecastStartTime.slice(0, 10) !== localDateInUtc8()
      || today.temperatureMin.value > today.temperatureMax.value) {
      return { message: '未取得有效的当日预报。' };
    }
    return {
      weather: today.daytime.condition.text,
      windPower: today.daytime.wind.scale,
      maximumTemperature: today.temperatureMax.value.toFixed(1),
      minimumTemperature: today.temperatureMin.value.toFixed(1),
      attributions: result.data.metadata.attributions,
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return { message: '获取天气超时，请重试。' };
    }
    return { message: '获取天气失败，请重试。' };
  }
}
