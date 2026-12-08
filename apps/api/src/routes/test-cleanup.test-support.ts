type Cleanup = () => Promise<void>;

/** 按资源获取的逆序清理，依次保留测试主体和各清理步骤的错误。 */
export async function runWithTestCleanup(
  run: (deferCleanup: (cleanup: Cleanup) => void) => Promise<void>,
): Promise<void> {
  const cleanups: Cleanup[] = [];
  const errors: unknown[] = [];
  try {
    await run((cleanup) => {
      cleanups.push(cleanup);
    });
  } catch (error) {
    errors.push(error);
  }

  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, '测试执行或清理发生多个错误', { cause: errors[0] });
  }
}
