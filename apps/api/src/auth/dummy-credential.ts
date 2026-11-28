/**
 * 登录时用于「账号不存在」分支的固定假哈希。
 * 与单测里的 FAKE_HASH 相同口径，让校验耗时接近真实账号路径。
 */
export const DUMMY_LOGIN_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';