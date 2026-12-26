import { execFile } from 'node:child_process';
import type { FastifyReply } from 'fastify';

import type { Db } from '../data/db.ts';
import { maintenanceDay, OFFICE_EXTENSIONS, PreviewJournal, previewSources } from './office-preview-jobs.ts';
import type { AppLogger } from '../logging.ts';
import { OfficePreviewCache, type Converted } from './office-preview-cache.ts';
import { readStoredFile } from './storage.ts';
import { buildErrorBody, ERROR_CODES } from '../errors.ts';

export function isOfficeDocument(extension: string): boolean {
  return OFFICE_EXTENSIONS.includes(extension);
}

// 按 PDF 首张纸的可见区域及旋转方向计算 100% 显示时的 CSS 像素。
async function previewSize(content: Buffer): Promise<string | undefined> {
  try {
    const { getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(content), { verbosity: 0 });
    try {
      const page = await pdf.getPage(1);
      const { width, height } = page.getViewport({ scale: 96 / 72 });
      if (width > 0 && height > 0 && Number.isFinite(width + height)) {
        return `${Math.ceil(width)}x${Math.ceil(height)}`;
      }
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    // 加密或不规范的 PDF 仍交给浏览器预览，使用默认窗口尺寸。
    if (!(error instanceof Error)) throw error;
    return undefined;
  }
}

export async function setPreviewSize(reply: FastifyReply, content: Buffer): Promise<void> {
  const size = await previewSize(content);
  if (size) reply.header('X-Preview-Size', size);
}

interface OfficeFile {
  readonly storageKey: string;
  readonly sha256: string;
  readonly extension: string;
  // 内置模板来自应用目录，和业务资料共用同一个限流队列及缓存。
  readonly templateBytes?: Buffer;
}

type Result = Converted | 'missing' | 'unavailable' | 'invalid';

// 每次替换原件都使用新的存储键。不同项目即便文件名和内容相同也不共享缓存。
function version(file: OfficeFile): string {
  return [file.storageKey, file.sha256, file.extension].join(':');
}

async function convert(executable: string, extension: string, source: Buffer): Promise<Result> {
  const { pdf, unavailable } = await new Promise<{ pdf?: Buffer; unavailable: boolean }>((resolve) => {
    const child = execFile(executable, [extension], {
      encoding: 'buffer',
      timeout: 45_000,
      maxBuffer: 64 * 1024 * 1024,
    }, (error, output) => {
      // Docker 的 125–127 表示运行环境或命令无法启动，和原件内容无关。
      if (error) {
        const code = error.code;
        resolve({ unavailable: code === 'ENOENT' || code === 'EACCES' ||
          code === 125 || code === 126 || code === 127 || error.killed === true });
        return;
      }
      resolve({ pdf: output, unavailable: false });
    });
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      // 进程提前退出时管道可能先关闭，保留退出码供上面的回调判断。
      if (error.code !== 'EPIPE') child.kill();
    });
    child.stdin?.end(source);
  });
  if (unavailable) return 'unavailable';
  if (!pdf || pdf.subarray(0, 5).toString() !== '%PDF-') return 'invalid';
  const size = await previewSize(pdf);
  return size ? { pdf, size } : 'invalid';
}

const MAX_CACHE_BYTES = 128 * 1024 * 1024;
const MAX_ENTRIES = 512;
const MAX_CONVERSIONS = 2;

interface PendingPreview {
  task: Promise<Result>;
  clients: FastifyReply['raw'][];
  warm: boolean;
  running: boolean;
}

interface Job {
  key: string;
  start: () => void;
}

export class OfficePreviews {
  private readonly cache = new Map<string, Converted>();
  private cacheBytes = 0;
  private readonly pending = new Map<string, PendingPreview>();
  private readonly foreground: Job[] = [];
  private readonly background: Job[] = [];
  private readonly history = new Map<string, OfficeFile>();
  private readonly failures = new Map<string, string>();
  private active = 0;
  private closed = false;

  private readonly disk: OfficePreviewCache;
  private readonly root: string;
  private readonly logger: AppLogger;
  private readonly executable: string | undefined;

  constructor(root: string, logger: AppLogger, executable = process.env.ONLYOFFICE_CONVERTER) {
    this.disk = new OfficePreviewCache(root, logger);
    this.root = root;
    this.logger = logger;
    this.executable = executable;
  }

  private journal: PreviewJournal | undefined;
  private day = maintenanceDay(Date.now());
  private timer: NodeJS.Timeout | undefined;
  private maintenance: Promise<void> | undefined;

  summary() {
    return { enabled: Boolean(this.executable), pending: this.history.size + this.pending.size, failed: this.failures.size };
  }

  private async save(): Promise<void> {
    if (!this.journal) return;
    await this.journal.save(() => ({
      day: this.day,
      pending: [...this.history.keys(), ...this.pending.keys()],
      failures: [...this.failures],
    }));
  }

  private async restore(db: Db): Promise<void> {
    const journal = new PreviewJournal(this.root, this.logger);
    const saved = await journal.read();
    if (saved) {
      this.day = saved.day;
      const pending = new Set(saved.pending);
      const failures = new Map(saved.failures);
      if (pending.size || failures.size) {
        const files = await previewSources(db);
        for (const file of files) {
          const key = version(file);
          if (this.pending.has(key) || this.history.has(key)) continue;
          const failure = failures.get(key);
          if (pending.has(key)) this.history.set(key, file);
          else if (failure) this.failures.set(key, failure);
        }
      }
    }
    this.journal = journal;
    await this.save();
    this.schedule();
  }

  async start(db: Db): Promise<void> {
    if (!this.executable) return;
    const tick = () => {
      if (this.closed || this.maintenance) return;
      this.maintenance = this.maintain(db).catch((error: Error) => {
        this.logger.warn({ errorName: error.name }, '预览任务恢复或维护失败，下个周期重新检查');
      }).finally(() => { this.maintenance = undefined; });
    };
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
    tick();
    await this.maintenance;
  }

  private async maintain(db: Db): Promise<void> {
    if (!this.journal) await this.restore(db);
    const day = maintenanceDay(Date.now());
    if (day <= this.day || this.closed) return;
    await this.disk.sweep();
    const files = await previewSources(db);
    if (this.closed) return;
    this.day = day;
    const count = await this.enqueue(files, false);
    this.logger.info({ count }, '预览缓存清理完成，历史资料已加入预热队列');
  }

  async enqueue(files: readonly OfficeFile[], retry: boolean): Promise<number> {
    const count = this.warmHistory(files, retry);
    await this.save();
    return count;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await this.maintenance;
    await this.save();
    this.journal = undefined;
    this.history.clear();
    this.cache.clear();
    this.cacheBytes = 0;
  }

  private remember(key: string, result: Converted): void {
    this.cache.set(key, result);
    this.cacheBytes += result.pdf.length;
    for (const [oldest, entry] of this.cache) {
      if (this.cacheBytes <= MAX_CACHE_BYTES && this.cache.size <= MAX_ENTRIES) break;
      this.cache.delete(oldest);
      this.cacheBytes -= entry.pdf.length;
    }
  }

  private forget(key: string): void {
    const item = this.cache.get(key);
    if (item) {
      this.cache.delete(key);
      this.cacheBytes -= item.pdf.length;
    }
    this.failures.delete(key);
  }

  // 只保留尚未送入转换队列的版本。按空闲槽推进，避免历史任务挤满上传队列。
  warmHistory(files: readonly OfficeFile[], retry: boolean): number {
    if (this.closed || !this.executable) return 0;
    let accepted = 0;
    for (const file of files) {
      const key = version(file);
      if (retry && !this.failures.has(key)) continue;
      if (this.history.has(key) || this.pending.has(key)) continue;
      this.history.set(key, file);
      accepted++;
    }
    this.schedule();
    return accepted;
  }

  async clear(files: readonly OfficeFile[]): Promise<number> {
    let cleared = 0;
    for (const file of files) {
      const key = version(file);
      if (this.pending.has(key) || this.history.has(key)) continue;
      this.forget(key);
      if (await this.disk.remove(key)) cleared++;
    }
    await this.save();
    return cleared;
  }

  async inspect(files: readonly (OfficeFile & { id: string; originalName: string })[]) {
    const items = [];
    // 控制并行文件句柄数量，轮询只读取文件元数据。
    for (let i = 0; i < files.length; i += 24) {
      const batch = await Promise.all(files.slice(i, i + 24).map(async file => {
        const key = version(file);
        const bytes = await this.disk.bytes(key);
        const pending = this.pending.get(key);
        const failure = this.failures.get(key);
        let state = 'missing';
        if (pending?.running) state = 'running';
        else if (pending || this.history.has(key)) state = 'queued';
        else if (failure) state = 'failed';
        else if (bytes) state = 'ready';
        else if (this.cache.has(key)) state = 'memory';
        return { id: file.id, name: file.originalName, state, bytes, failure };
      }));
      items.push(...batch);
    }
    return { enabled: Boolean(this.executable), items };
  }

  private schedule(): void {
    if (this.closed) return;
    while (this.active < MAX_CONVERSIONS) {
      const job = this.foreground.shift() ?? this.background.shift();
      if (!job) {
        const next = this.history.entries().next();
        if (next.done) return;
        const [key, file] = next.value;
        // 主动预热时重新校验磁盘副本，不能被内存命中掩盖损坏或过期。
        this.history.delete(key);
        this.forget(key);
        void this.request(file).catch(() => this.logger.warn({}, '历史资料预热失败'));
        return;
      }
      this.active++;
      job.start();
    }
  }

  private async load(file: OfficeFile, key: string): Promise<Result> {
    if (!this.executable) return 'unavailable';
    try {
      const cached = await this.disk.read(key);
      if (cached) {
        if (!this.closed) this.remember(key, cached);
        return cached;
      }
      await this.save();
      const bytes = file.templateBytes ?? await readStoredFile(this.root, file.storageKey);
      const result = await convert(this.executable, file.extension, bytes);
      if (typeof result !== 'string') {
        await this.disk.write(key, result);
        if (!this.closed) this.remember(key, result);
      }
      return result;
    } catch (error) {
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
      this.logger.warn({ missing }, '读取或转换 Office 文件失败');
      return missing ? 'missing' : 'unavailable';
    }
  }

  private request(file: OfficeFile, client?: FastifyReply['raw']): Promise<Result> {
    const key = version(file);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached);
    }
    const pending = this.pending.get(key);
    if (pending) {
      // 用户已点开正在等待预转换的原件，提升原任务优先级。
      if (client) {
        pending.clients.push(client);
        const index = this.background.findIndex(job => job.key === key);
        if (index >= 0) this.foreground.push(...this.background.splice(index, 1));
      } else {
        pending.warm = true;
      }
      return pending.task;
    }
    // 内存命中不能取消排队中的磁盘修复。真正接手转换后，即使窗口关闭也要完成预热。
    const warming = this.history.delete(key);
    const task = new Promise<Result>((resolve) => {
      const queue = client ? this.foreground : this.background;
      queue.push({
        key,
        start: () => {
          const job = this.pending.get(key);
          // 一个窗口取消不影响其他等待者。无人等待且不需预热时跳过排队任务。
          if (this.closed || !job || (!job.warm && job.clients.every(raw => raw.destroyed))) {
            resolve('unavailable');
            return;
          }
          job.running = true;
          this.failures.delete(key);
          resolve(this.load(file, key).then(result => {
            if (typeof result === 'string') {
              if (this.failures.size >= 4096) this.failures.delete(this.failures.keys().next().value!);
              this.failures.set(key, result);
            }
            return result;
          }));
        },
      });
    }).finally(() => {
      this.pending.delete(key);
      this.active--;
      this.schedule();
      if (!this.closed) void this.save();
    });
    this.pending.set(key, { task, clients: client ? [client] : [], warm: warming || !client, running: false });
    this.schedule();
    return task;
  }

  // 只等待任务落盘，不等待转换。上传峰值溢出的任务进入历史队列。
  async prepare(file: OfficeFile): Promise<void> {
    if (!this.executable || this.closed || !isOfficeDocument(file.extension)) return;
    if (this.background.length >= MAX_ENTRIES) {
      await this.enqueue([file], false);
      return;
    }
    void this.request(file).catch(() => this.logger.warn({}, '后台预转换失败'));
    await this.save();
  }

  async send(
    reply: FastifyReply,
    file: OfficeFile,
    lookup: () => Promise<OfficeFile | null | undefined>,
  ): Promise<void> {
    if (!this.executable || !isOfficeDocument(file.extension)) {
      reply.code(400).send(buildErrorBody(ERROR_CODES.previewNotSupported, '文档预览服务未启用，请下载原件查看', reply.request.id));
      return;
    }
    const result = await this.request(file, reply.raw);
    if (reply.raw.destroyed) return;
    // 排队或转换期间可能被撤销共享、替换或删除，不能沿用首位请求者的权限。
    const current = await lookup();
    if (current === undefined) return;
    if (!current || version(current) !== version(file) || result === 'missing') {
      reply.code(404).send(buildErrorBody(ERROR_CODES.fileNotFound, '资料文件不存在', reply.request.id));
      return;
    }
    if (result === 'unavailable') {
      reply.code(503).send(buildErrorBody(ERROR_CODES.previewNotSupported,
        'ONLYOFFICE 预览服务暂不可用，请联系管理员检查转换服务后重试。', reply.request.id));
      return;
    }
    if (result === 'invalid') {
      reply.code(422).send(buildErrorBody(ERROR_CODES.previewNotSupported,
        '文档转换失败，请检查文件是否损坏或加密，也可下载原件查看。', reply.request.id));
      return;
    }
    reply.header('X-Preview-Size', result.size);
    reply.type('application/pdf')
      .header('Content-Disposition', 'inline; filename="preview.pdf"')
      .header('Content-Security-Policy', 'sandbox')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .send(result.pdf);
  }
}
