/**
 * 解压 trace.zip 后在文本产物中检索口令、电话、Bearer、JWT；无产物时退出 0。
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import {
  collectFilesRecursive,
  findTraceZipFiles,
  inspectTraceZip,
  loadCredentialNeedles,
  searchTextForSensitive,
} from "./trace-redaction-shared.mjs";

const RESULTS_DIR = path.resolve(process.cwd(), "e2e/test-results");
const CREDENTIALS_FILE = process.env.SEED_CREDENTIALS_FILE;

const LOOSE_TEXT_EXTENSIONS = new Set([".md", ".txt", ".json"]);

function main() {
  if (!existsSync(RESULTS_DIR)) {
    process.stdout.write("trace 脱敏检查跳过：无 test-results 目录\n");
    return;
  }
  const zips = findTraceZipFiles(RESULTS_DIR);
  const looseFiles = collectFilesRecursive(RESULTS_DIR).filter((file) => !file.endsWith("trace.zip"));
  if (zips.length === 0 && looseFiles.length === 0) {
    process.stdout.write("trace 脱敏检查跳过：e2e/test-results 无产物\n");
    return;
  }
  if (!CREDENTIALS_FILE) {
    process.stderr.write("存在 Playwright 产物但缺少 SEED_CREDENTIALS_FILE，无法做 trace 脱敏检查\n");
    process.exitCode = 1;
    return;
  }
  const needles = loadCredentialNeedles(CREDENTIALS_FILE);
  const hits = [];
  for (const zipPath of zips) {
    const zipHits = inspectTraceZip(zipPath, needles);
    for (const hit of zipHits) {
      hits.push({ file: `${zipPath}::${path.basename(hit.file)}`, kinds: hit.kinds });
    }
  }
  for (const filePath of looseFiles) {
    if (!LOOSE_TEXT_EXTENSIONS.has(path.extname(filePath))) continue;
    const kinds = searchTextForSensitive(readFileSync(filePath, "utf8"), needles);
    if (kinds.length > 0) {
      hits.push({ file: filePath, kinds });
    }
  }
  if (hits.length > 0) {
    process.stderr.write(`trace 脱敏检查失败：发现敏感字面量（${hits.length} 处）\n`);
    for (const hit of hits) {
      process.stderr.write(`- ${hit.file}（${hit.kinds.join(", ")}）\n`);
    }
    process.exitCode = 1;
    return;
  }
  process.stdout.write("trace 脱敏检查通过：解压后未检出口令/电话/Bearer/JWT\n");
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`trace 脱敏检查异常：${message}\n`);
  process.exitCode = 1;
}