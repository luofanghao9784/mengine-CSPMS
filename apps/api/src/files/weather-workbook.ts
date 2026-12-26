import type { WeatherRecord } from '../data/project-home.ts';

const SEVERE_WEATHER = ['大雨', '雨夹雪', '冰雹', '大雪', '凝冻'];

export function isClaimableWeather(record: WeatherRecord): boolean {
  return Number(record.minimumTemperature) <= 5
    || Number(record.maximumTemperature) >= 35
    || record.windPower >= 6
    || SEVERE_WEATHER.includes(record.weather);
}
