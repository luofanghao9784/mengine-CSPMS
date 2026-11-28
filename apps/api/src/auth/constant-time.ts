import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * 常量时间比较：两侧先各自做 SHA-256 摘要，再用 `timingSafeEqual` 比较。
 *
 * 直接比较原始字节有两个问题：`timingSafeEqual` 要求长度一致，长度不等时提前返回，
 * 调用方会因此泄露长度；逐字节 `===` 遇到第一个不同字节就返回，时间随匹配前缀长度变化。
 * 先摘要成定长再比较，长度与内容都不会体现在耗时上。
 *
 * 注意：摘要会把「长度不同但摘要相同」的情况也判成相等，所以仍然显式比较长度。
 * 本模块只用于调用方自行比较派生值（如一次性令牌摘要、CSRF 令牌）；
 * argon2 的口令校验与 jose 的验签内部已使用常量时间比较，不需要再包一层。
 */
export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  const leftDigest = createHash('sha256').update(left).digest();
  const rightDigest = createHash('sha256').update(right).digest();
  const sameDigest = timingSafeEqual(leftDigest, rightDigest);
  return sameDigest && left.byteLength === right.byteLength;
}
