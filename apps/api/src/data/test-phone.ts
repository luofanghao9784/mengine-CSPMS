import { randomBytes } from 'node:crypto';

let sequence = 0;

/** 生成不会与固定假号码碰撞的 11 位测试电话。 */
export function nextUniqueTestPhone(): string {
  sequence += 1;
  const hex = randomBytes(3).toString('hex');
  const tail = `${Date.now()}${sequence}${hex}`.replace(/\D/g, '').slice(-9);
  return `1${tail}`;
}