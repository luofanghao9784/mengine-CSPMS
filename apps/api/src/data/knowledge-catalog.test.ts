import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_FOLDERS,
  KNOWLEDGE_PLATFORM_FOLDER_CODE,
  KNOWLEDGE_PROJECT_UPLOAD_FOLDER_CODE,
  KNOWLEDGE_UPLOAD_FOLDER_CODES,
  isKnowledgeFolderCode,
  isKnowledgeUploadFolder,
} from './knowledge-catalog.ts';

describe('F-49 知识库目录清单', () => {
  it('7 个平级目录，名称与顺序对齐立达', () => {
    expect(KNOWLEDGE_FOLDERS).toHaveLength(7);
    expect(KNOWLEDGE_FOLDERS.map((folder) => folder.name)).toEqual([
      '平台知识库（国标）',
      '主管部门下发文件',
      '建设单位下发文件',
      '公司下发文件',
      '项目上报文件',
      '规范标准',
      '公司标准',
    ]);
    expect(KNOWLEDGE_FOLDERS.map((folder) => folder.code)).toEqual([
      'kb270',
      'kb272',
      'kb273',
      'kb274',
      'kb275',
      'kb276',
      'kb277',
    ]);
  });

  it('平台知识库只读且不可上传，项目上传固定为项目上报文件', () => {
    expect(KNOWLEDGE_PLATFORM_FOLDER_CODE).toBe('kb270');
    expect(KNOWLEDGE_PROJECT_UPLOAD_FOLDER_CODE).toBe('kb275');
    expect(isKnowledgeFolderCode('kb270')).toBe(true);
    expect(isKnowledgeFolderCode('kb999')).toBe(false);
    expect(isKnowledgeUploadFolder('kb270')).toBe(false);
    expect(isKnowledgeUploadFolder('kb275')).toBe(true);
    expect(KNOWLEDGE_UPLOAD_FOLDER_CODES).toHaveLength(6);
    expect(KNOWLEDGE_UPLOAD_FOLDER_CODES).not.toContain('kb270');
  });
});