-- F-94 登录与密码闭环：首次登录强制改密标志 + 认证审计事件。
--
-- 1) users.must_change_password：管理员重置密码 / 新建账号初始口令后置 TRUE；
--    本人改密成功后置 FALSE。默认 FALSE，可空库重放，线上旧账号不受影响。
-- 2) auth_events：只记事件类型、操作者、目标、时间与来源 IP，**不记任何口令或口令摘要**。
--    actor_user_id 允许为空：命令行应急重置没有登录用户，记 actor_user_id = NULL。
-- 3) login_attempts 增加改密限流键类型：改密按「账号 + IP」双维计数，
--    与登录的 phone/ip 计数互不干扰（改密账号键直接使用 users.id，不含手机号）。
--
-- 迁移可重复执行（IF NOT EXISTS / 先删后建约束），不写死任何角色名，
-- 表权限依赖建库时的默认授权。
--
-- 手工回滚（本文件只做加法，回滚不丢失既有业务数据）：
--   DROP TABLE IF EXISTS auth_events;
--   ALTER TABLE login_attempts DROP CONSTRAINT IF EXISTS login_attempts_key_type_check;
--   ALTER TABLE login_attempts ADD CONSTRAINT login_attempts_key_type_check
--     CHECK (key_type IN ('phone', 'ip'));
--   ALTER TABLE users DROP COLUMN IF EXISTS must_change_password;

BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS auth_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  actor_user_id UUID REFERENCES users (id) ON DELETE SET NULL,
  target_user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_events_event_type_check CHECK (
    event_type IN ('password_change', 'password_reset', 'password_reset_cli')
  )
);

CREATE INDEX IF NOT EXISTS auth_events_target_user_created_idx
  ON auth_events (target_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS auth_events_actor_user_created_idx
  ON auth_events (actor_user_id, created_at DESC)
  WHERE actor_user_id IS NOT NULL;

-- 改密限流键类型：与登录的 phone/ip 分开，避免一次改密失败把登录也锁住。
ALTER TABLE login_attempts
  DROP CONSTRAINT IF EXISTS login_attempts_key_type_check;
ALTER TABLE login_attempts
  ADD CONSTRAINT login_attempts_key_type_check CHECK (
    key_type IN ('phone', 'ip', 'password_change_user', 'password_change_ip')
  );

-- 审计表只允许追加与读取：回收 DELETE，避免应用角色误删审计记录。
-- 按 F-31b 的写法先判断角色是否存在，测试机单角色部署下整段跳过。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') THEN
    GRANT SELECT, INSERT ON auth_events TO mengine_app;
    REVOKE DELETE, UPDATE ON auth_events FROM mengine_app;
  END IF;
END
$$;

COMMIT;