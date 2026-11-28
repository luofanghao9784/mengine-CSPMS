/** 脚手架占位，不含业务逻辑。 */
export const placeholder = true;

// 试验：故意加一个空 catch，用来验证 CI 上的 rules-check 会失败，验证完立即还原。
export function trialSwallowDemo() {
  try {
    return placeholder;
  } catch {
  }
}
