import type { UserRecord } from './types.ts';

export interface UserRowForTest {
  id: string;
  phone: string;
  display_name: string;
  password_hash: string;
  is_active: boolean;
  is_platform_admin: boolean;
  token_version: number;
  id_card_last6: string | null;
  must_change_password: boolean;
  created_at: Date;
  updated_at: Date;
}

export const FAKE_USER_ROW: UserRowForTest = {
  id: '00000000-0000-4000-8000-000000000099',
  phone: '10000009001',
  display_name: '测试-用户（演示）',
  password_hash: '$argon2id$v=19$m=19456,t=2,p=1$VGVzdFNhbHQ$VGVzdEhhc2hWYWx1ZVRlc3RBcHB0ZXN0',
  is_active: true,
  is_platform_admin: false,
  token_version: 0,
  id_card_last6: null,
  must_change_password: false,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_at: new Date('2026-01-01T00:00:00.000Z'),
};

/** 与 users.ts 中 toUserRecord 保持相同映射，供单测断言字段集合。 */
export function toUserRecordForTest(row: UserRowForTest): UserRecord {
  return {
    id: row.id,
    phone: row.phone,
    displayName: row.display_name,
    isActive: row.is_active,
    isPlatformAdmin: row.is_platform_admin,
    tokenVersion: row.token_version,
    idCardLast6: row.id_card_last6,
    mustChangePassword: row.must_change_password,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}