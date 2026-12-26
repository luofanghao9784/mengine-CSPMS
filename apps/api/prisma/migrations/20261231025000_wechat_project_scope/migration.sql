-- 小程序会话只记录来源。每次访问都按最新的公司和项目任职判断范围。
ALTER TABLE auth_sessions ADD COLUMN is_wechat BOOLEAN NOT NULL DEFAULT FALSE;
