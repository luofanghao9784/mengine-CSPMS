import { relative } from 'node:path';
import { BaseSequencer } from 'vitest/node';
import { databaseSeconds } from './plan.mjs';

// 长文件先执行，两个进程各自完成后再领取下一个文件，避免最后只剩一个长文件。
class DatabaseSequencer extends BaseSequencer {
  sort(files) {
    const cost = file => databaseSeconds(relative(process.cwd(), file.moduleId));
    return [...files].sort((a, b) => cost(b) - cost(a));
  }
}

export default {
  test: {
    maxWorkers: 2,
    setupFiles: ['../../scripts/ci/db-worker.mjs'],
    sequence: { sequencer: DatabaseSequencer },
  },
};
