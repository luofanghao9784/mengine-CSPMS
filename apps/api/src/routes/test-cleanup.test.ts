import { describe, expect, it, vi } from 'vitest';

import { runWithTestCleanup } from './test-cleanup.test-support.ts';

const bodyError = new Error('（测试）主体失败');
const closeError = new Error('（测试）关闭应用失败');
const dropSchemaError = new Error('（测试）删除 schema 失败');

function runFixture(failures: readonly Error[]) {
  const step = (error: Error) => vi.fn(async () => {
    if (failures.includes(error)) throw error;
  });
  const body = step(bodyError);
  const close = step(closeError);
  const dropSchema = step(dropSchemaError);
  const result = runWithTestCleanup(async (deferCleanup) => {
    deferCleanup(dropSchema);
    deferCleanup(close);
    await body();
  });
  return { result, close, dropSchema };
}

describe('测试资源清理', () => {
  it.each([
    ['主体和关闭应用失败', [bodyError, closeError]],
    ['主体和删除 schema 失败', [bodyError, dropSchemaError]],
    ['主体、关闭应用和删除 schema 均失败', [bodyError, closeError, dropSchemaError]],
    ['主体成功，关闭应用和删除 schema 均失败', [closeError, dropSchemaError]],
  ])('%s时按发生顺序保留全部错误', async (_label, failures) => {
    const { result, close, dropSchema } = runFixture(failures);
    await expect(result).rejects.toBeInstanceOf(AggregateError);
    await expect(result).rejects.toMatchObject({ errors: failures, cause: failures[0] });
    expect(close).toHaveBeenCalledTimes(1);
    expect(dropSchema).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledBefore(dropSchema);
  });

  it.each([bodyError, closeError, dropSchemaError])('仅有 $message 时原样抛出', async (failure) => {
    const { result, close, dropSchema } = runFixture([failure]);
    await expect(result).rejects.toBe(failure);
    expect(close).toHaveBeenCalledTimes(1);
    expect(dropSchema).toHaveBeenCalledTimes(1);
  });

  it('主体成功后按逆序完成清理', async () => {
    const { result, close, dropSchema } = runFixture([]);
    await expect(result).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
    expect(dropSchema).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledBefore(dropSchema);
  });
});
