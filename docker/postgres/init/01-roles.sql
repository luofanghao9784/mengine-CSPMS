-- F-13 本地开发库初始化：建立「迁移角色 / 应用角色」分离的权限约定。
--
-- 本脚本只在容器**首次**创建数据目录时执行一次（docker-entrypoint-initdb.d 的语义）。
-- 里面没有任何真实凭据：口令都是本地假值，只对 127.0.0.1 上的本地库有意义。
--
-- 权限模型（README「数据库」一节有同样一份说明）：
--   mengine_migrator —— 库属主，负责 DDL：建库、建 schema、跑迁移。
--   mengine_app      —— 应用运行期角色，只给 CONNECT + USAGE，不给 CREATE，
--                       不是超级用户、不是库属主，无法 DROP DATABASE。

-- 应用角色：本地假口令，仅在 127.0.0.1 的本地开发库上有效。
CREATE ROLE mengine_app LOGIN PASSWORD 'local-dev-only-app';

-- 应用角色能连库、能用 public，但不能在 public 里建对象：
-- 业务表一律由迁移角色创建，应用只读写。
GRANT CONNECT ON DATABASE mengine TO mengine_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO mengine_app;

-- 默认权限：作用于迁移角色**以后新建**的对象，不影响已经存在的对象
-- （新建时会自动套用，不需要每条迁移再手工 GRANT）。
-- 已存在对象的授权要用 GRANT ... ON ALL TABLES IN SCHEMA 另行处理；
-- 但本脚本只在数据库首次初始化时执行，此时还没有任何业务表
-- （业务表都由之后的迁移以迁移角色创建，自动套用下面的默认权限），
-- 所以这里不需要对已有对象另行 GRANT。
ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mengine_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mengine_app;

-- 应用角色不允许建库（默认就没有），这里显式收紧，避免镜像默认值变化。
ALTER ROLE mengine_app NOCREATEDB NOCREATEROLE NOSUPERUSER;
