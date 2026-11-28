import type { Db } from '../data/db.ts';

export type GuardDbFailMode = 'off' | 'unavailable' | 'logic';

function isGuardMembershipQuery(sql: string): boolean {
  return sql.includes('tenant_members') || sql.includes('project_members');
}

export interface GuardFailDb extends Db {
  setGuardDbFailMode(mode: GuardDbFailMode): void;
}

/** 包装 Db：仅在守卫成员查询路径上模拟失败，认证阶段 users 查询不受影响。 */
export function createGuardFailDb(innerDb: Db): GuardFailDb {
  let mode: GuardDbFailMode = 'off';
  return {
    query: (sql, params) => {
      if (mode !== 'off' && isGuardMembershipQuery(sql)) {
        if (mode === 'unavailable') {
          return Promise.reject(Object.assign(new Error('测试-库不可达'), { code: 'ECONNREFUSED' }));
        }
        return Promise.reject(Object.assign(new Error('测试-数据错误'), { code: '22P02' }));
      }
      return innerDb.query(sql, params);
    },
    transaction: (fn) => innerDb.transaction(fn),
    close: () => innerDb.close(),
    setGuardDbFailMode(next) {
      mode = next;
    },
  };
}