-- F-31：服务端会话表。令牌只带会话 id（sid），不存令牌原文，
-- 登出时吊销单个会话，改密/停用仍由 users.token_version 让全部旧令牌失效。

CREATE TABLE auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ
);

CREATE INDEX auth_sessions_user_id_idx ON auth_sessions (user_id);
CREATE INDEX auth_sessions_expires_at_idx ON auth_sessions (expires_at);

-- 应用角色只需读写现有会话：登录插入、鉴权查询、登出标记吊销。
-- 显式回收 DELETE，避免 public schema 的默认授权把删除权限一并带过来。
GRANT SELECT, INSERT, UPDATE ON auth_sessions TO mengine_app;
REVOKE DELETE ON auth_sessions FROM mengine_app;