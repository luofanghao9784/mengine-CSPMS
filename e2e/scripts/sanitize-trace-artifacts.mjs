/**
 * 上传/自检前：对 e2e/test-results 内所有 trace.zip 做真脱敏并重新打包。
 */
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  findTraceZipFiles,
  loadCredentialNeedles,
  sanitizeTraceZipInPlace,
} from "./trace-redaction-shared.mjs";

const RESULTS_DIR = path.resolve(process.cwd(), "e2e/test-results");
const CREDENTIALS_FILE = process.env.SEED_CREDENTIALS_FILE;

function main() {
  if (!CREDENTIALS_FILE) {
    process.stderr.write("缺少 SEED_CREDENTIALS_FILE，无法脱敏 trace\n");
    process.exitCode = 1;
    return;
  }
  if (!existsSync(RESULTS_DIR)) {
    process.stdout.write("trace 脱敏跳过：无 test-results 目录\n");
    return;
  }
  const zips = findTraceZipFiles(RESULTS_DIR);
  if (zips.length === 0) {
    process.stdout.write("trace 脱敏跳过：无 trace.zip\n");
    return;
  }
  const needles = loadCredentialNeedles(CREDENTIALS_FILE);
  for (const zipPath of zips) {
    sanitizeTraceZipInPlace(zipPath, needles);
    process.stdout.write(`已脱敏：${path.relative(process.cwd(), zipPath)}\n`);
  }
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`trace 脱敏失败：${message}\n`);
  process.exitCode = 1;
}