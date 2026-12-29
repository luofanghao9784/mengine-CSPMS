import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const assets = path.resolve(import.meta.dirname, '../miniprogram/assets');
const backgrounds = [
  'site-cover.jpg',
  'dashboard/records-steel.jpg',
  'dashboard/records-viaduct.jpg',
  'dashboard/records-crane.jpg',
  'dashboard/progress-glass.jpg',
  'dashboard/weather/rain.jpg',
  'dashboard/weather/snow.jpg',
];

it('横卡背景维持 JPEG，蓝色标志保留透明通道，八张资源合计不超过 505 KiB', () => {
  const logo = readFileSync(path.join(assets, 'brand-blue.png'));
  expect(logo.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(logo[25]).toBe(6); // PNG 的 IHDR 颜色类型为带透明通道的真彩色。
  let bytes = logo.length;
  for (const name of backgrounds) {
    const image = readFileSync(path.join(assets, name));
    expect(image.readUInt16BE(0), name).toBe(0xffd8);
    expect(image.readUInt16BE(image.length - 2), name).toBe(0xffd9);
    bytes += image.length;
  }
  expect(bytes).toBeLessThanOrEqual(505 * 1024);
});

it('随包图片合计不超过 950 KiB', () => {
  const bytes = readdirSync(assets, { recursive: true })
    .filter(name => /\.(?:jpe?g|png|webp|gif|svg)$/i.test(name))
    .reduce((sum, name) => sum + statSync(path.join(assets, name)).size, 0);
  expect(bytes).toBeLessThanOrEqual(950 * 1024);
});
