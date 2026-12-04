-- F-98b（PC-4）：知识库上传放宽到常见 Office、图片、txt 与 CAD。
--
-- 应用层已把公司/项目知识库与平台知识库的扩展名白名单扩为
-- KNOWLEDGE_FILE_EXTENSIONS（见 apps/api/src/files/file-types.ts），但
-- document_files 与 platform_knowledge_files 的 CHECK 仍停在旧白名单，
-- 插入 xls/xlsx/ppt/pptx/png/gif/bmp/txt/dwg/dxf 时会被数据库拒绝。
--
-- 本迁移只扩大这两条 CHECK，不改任何既有行数据；资料归档、危大、事件回复、
-- 记录附件等路径仍由应用层 ARCHIVE_FILE_EXTENSIONS 限制，本迁移不放宽
-- 那些路由，也不改它们自身表的 CHECK。
--
-- document_files 保留 F-68 已有的 jpeg；platform_knowledge_files 采用与
-- KNOWLEDGE_FILE_EXTENSIONS 相同的列表（应用只存归一化后的 jpg，故不单列 jpeg）。
-- 迁移可重复执行（DROP + ADD）；回滚见文件末尾注释。

BEGIN;

ALTER TABLE document_files
  DROP CONSTRAINT IF EXISTS document_files_extension_check;
ALTER TABLE document_files
  ADD CONSTRAINT document_files_extension_check CHECK (
    extension IN (
      'rar', 'zip', 'doc', 'docx', 'pdf', 'jpg', 'jpeg', 'png',
      'xls', 'xlsx', 'ppt', 'pptx', 'gif', 'bmp', 'txt', 'dwg', 'dxf'
    )
  );

ALTER TABLE platform_knowledge_files
  DROP CONSTRAINT IF EXISTS platform_knowledge_files_extension_check;
ALTER TABLE platform_knowledge_files
  ADD CONSTRAINT platform_knowledge_files_extension_check CHECK (
    extension IN (
      'rar', 'zip', 'doc', 'docx', 'pdf', 'jpg',
      'xls', 'xlsx', 'ppt', 'pptx', 'png', 'gif', 'bmp', 'txt', 'dwg', 'dxf'
    )
  );

COMMIT;

-- 回滚（人工执行）：再改回扩大前的 CHECK。
-- BEGIN;
-- ALTER TABLE document_files
--   DROP CONSTRAINT IF EXISTS document_files_extension_check;
-- ALTER TABLE document_files
--   ADD CONSTRAINT document_files_extension_check CHECK (
--     extension IN ('rar', 'zip', 'doc', 'docx', 'pdf', 'jpg', 'jpeg', 'png')
--   );
-- ALTER TABLE platform_knowledge_files
--   DROP CONSTRAINT IF EXISTS platform_knowledge_files_extension_check;
-- ALTER TABLE platform_knowledge_files
--   ADD CONSTRAINT platform_knowledge_files_extension_check CHECK (
--     extension IN ('rar', 'zip', 'doc', 'docx', 'pdf', 'jpg')
--   );
-- COMMIT;