-- F-13 本地开发库初始化：建测试库，供 `db:migrate` / 测试用例在本地使用。
--
-- 测试库名以 `_test` 结尾——`db:reset` 只允许操作这种名字的库
-- （闸门实现见 apps/api/src/db/target.ts）。开发库 `mengine` 不在允许之列。
--
-- 同样没有任何真实凭据：口令是本地假值，只对 127.0.0.1 上的本地库有意义。

CREATE DATABASE mengine_test OWNER mengine_migrator;

GRANT CONNECT ON DATABASE mengine_test TO mengine_app;

-- 测试库里同样收窄 public schema：应用角色只能读写，不能建表。
\connect mengine_test
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO mengine_app;

-- 默认权限：作用于迁移角色以后新建的对象（详见 01-roles.sql 的说明）。
ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mengine_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mengine_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO mengine_app;
