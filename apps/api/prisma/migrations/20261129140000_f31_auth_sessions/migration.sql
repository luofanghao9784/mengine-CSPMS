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
--
-- F-31b：不写死「假设应用角色一定存在」。测试机（jianli_demo）没有 mengine_app，
-- 直接 GRANT/REVOKE 会报 42704 并让整条迁移失败，所以先查 pg_roles：
--   - 角色存在（本地开发库、CI 的 split-role 环境）：按 F-31 原意授权并回收 DELETE；
--   - 角色不存在（测试机单角色部署，表属主即应用角色）：整段跳过，
--     权限由建库时的 ALTER DEFAULT PRIVILEGES / 表属主身份决定。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT, INSERT, UPDATE ON auth_sessions TO mengine_app;
    REVOKE DELETE ON auth_sessions FROM mengine_app;
  END IF;
END
$$;