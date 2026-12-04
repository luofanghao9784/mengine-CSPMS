import { describe, expect, it } from 'vitest';

import { findSensitiveLogLeak } from './platform-user-reset-log-guard.ts';

// 全部为编造的测试值，带「测试-」标记，不对应任何真实账号或凭据。
const FAKE_AUTH_FAILURE_LOG =
  '{"level":"warn","time":"2026-12-04T21:14:38.700Z","msg":"authentication failed",' +
  '"requestId":"测试-假请求-id","authFailureCode":"TOKEN_VERSION_MISMATCH"}';
const FAKE_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0';

describe('findSensitiveLogLeak', () => {
  it('不误伤既有认证失败日志码 TOKEN_VERSION_MISMATCH', () => {
    // 旧断言确实会误伤：这就是 CI 失败根因；收窄后必须放行这条正常 warn。
    expect(/password_hash|token_version|must_change_password/iu.test(FAKE_AUTH_FAILURE_LOG)).toBe(
      true,
    );
    expect(findSensitiveLogLeak(FAKE_AUTH_FAILURE_LOG)).toBeNull();
  });

  it.each([
    ['password_hash 作为 JSON 键', `{"password_hash":"${FAKE_PASSWORD_HASH}"}`, 'json-key'],
    ['passwordHash 作为 JSON 键', '{"passwordHash":"测试-假摘要"}', 'json-key'],
    ['token_version 作为 JSON 键', '{"token_version":7}', 'json-key'],
    ['tokenVersion 作为 JSON 键', '{"tokenVersion":7}', 'json-key'],
    ['must_change_password 作为 JSON 键', '{"must_change_password":true}', 'json-key'],
    ['mustChangePassword 作为 JSON 键', '{"mustChangePassword":true}', 'json-key'],
    [
      '临时口令作为 JSON 键',
      '{"temporaryPassword":"测试-假临时口令-勿用"}',
      'json-key',
    ],
    ['新口令作为 JSON 键', '{"newPassword":"测试-假新口令-勿用"}', 'json-key'],
    ['password_hash 赋值', 'UPDATE users SET password_hash = $2', 'assignment'],
    ['token_version 赋值', 'UPDATE users SET token_version = token_version + 1', 'assignment'],
    ['must_change_password 赋值', 'UPDATE users SET must_change_password = TRUE', 'assignment'],
    ['口令摘要单独出现', `密码摘要：${FAKE_PASSWORD_HASH}`, 'password-hash'],
  ])('仍能抓到真泄露：%s', (_label, text, kind) => {
    expect(findSensitiveLogLeak(text)?.kind).toBe(kind);
  });

  it('字段名仅作为普通文字出现时不误报', () => {
    expect(findSensitiveLogLeak('{"msg":"password_hash 字段已核对，无泄露"}')).toBeNull();
    expect(findSensitiveLogLeak('{"msg":"token_version mismatch 已排查"}')).toBeNull();
  });
});