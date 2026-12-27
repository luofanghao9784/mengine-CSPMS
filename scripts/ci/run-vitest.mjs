import { listVitest, runVitest, vitestSuites } from './plan.mjs';

const suite = vitestSuites[process.argv[2]];
if (!suite) throw new Error('未指定有效的测试组');
const { cwd, filters } = suite;
// 沿用工作区原有测试命令，保留共享包的覆盖率检查。
const args = cwd === '.' ? ['exec', 'vitest', 'run', ...filters] : ['run', 'test'];
runVitest(cwd, listVitest(cwd, filters), args);
