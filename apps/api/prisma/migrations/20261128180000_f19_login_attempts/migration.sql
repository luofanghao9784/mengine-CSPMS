-- F-19：登录失败限流（按电话号摘要与来源 IP 计数，不存电话明文）。

CREATE TABLE login_attempts (
  key_type TEXT NOT NULL,
  key_value TEXT NOT NULL,
  fail_count INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ(6) NOT NULL,
  locked_until TIMESTAMPTZ(6),
  CONSTRAINT login_attempts_pkey PRIMARY KEY (key_type, key_value),
  CONSTRAINT login_attempts_key_type_check CHECK (key_type IN ('phone', 'ip'))
);

CREATE INDEX login_attempts_locked_until_idx ON login_attempts (locked_until)
  WHERE locked_until IS NOT NULL;