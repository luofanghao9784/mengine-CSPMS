/**
 * trace.zip 解压、脱敏与敏感内容检索（仅用 Node + 系统 unzip/zip）。
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const TEXT_EXTENSIONS = new Set([
  "",
  ".trace",
  ".network",
  ".json",
  ".md",
  ".txt",
  ".html",
  ".xml",
]);

const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;

export function loadCredentialNeedles(credentialsPath) {
  const raw = readFileSync(credentialsPath, "utf8");
  const doc = JSON.parse(raw);
  if (!Array.isArray(doc.accounts)) {
    throw new Error("凭据文件格式无效");
  }
  const passwords = [];
  const phones = [];
  for (const account of doc.accounts) {
    if (typeof account?.password === "string" && account.password.length > 0) {
      passwords.push(account.password);
    }
    if (typeof account?.phone === "string" && account.phone.length > 0) {
      phones.push(account.phone);
    }
  }
  return { passwords, phones };
}

function isMostlyText(buffer) {
  if (buffer.length === 0) return true;
  let nonPrintable = 0;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (const byte of sample) {
    if (byte === 9 || byte === 10 || byte === 13) continue;
    if (byte < 32 || byte === 127) nonPrintable += 1;
  }
  return nonPrintable / sample.length < 0.1;
}

export function redactTextContent(text, needles) {
  let out = text;
  for (const password of needles.passwords) {
    if (password.length >= 4) {
      out = out.split(password).join("[REDACTED-PASSWORD]");
    }
  }
  for (const phone of needles.phones) {
    if (phone.length >= 4) {
      out = out.split(phone).join("[REDACTED-PHONE]");
    }
  }
  out = out.replace(BEARER_PATTERN, "Bearer [REDACTED]");
  out = out.replace(JWT_PATTERN, "[REDACTED-JWT]");
  out = out.replace(/"password"\s*:\s*"[^"]*"/g, '"password":"[REDACTED]"');
  out = out.replace(/"phone"\s*:\s*"[^"]*"/g, '"phone":"[REDACTED]"');
  out = out.replace(/"text"\s*:\s*"[^"]{4,}"/g, (match) => {
    if (match.includes("REDACTED")) return match;
    return '"text":"[REDACTED]"';
  });
  return out;
}

export function collectFilesRecursive(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      collectFilesRecursive(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

export function findTraceZipFiles(resultsDir) {
  const all = collectFilesRecursive(resultsDir);
  return all.filter((file) => file.endsWith("trace.zip"));
}

export function extractZip(zipPath, destDir) {
  execFileSync("unzip", ["-q", "-o", zipPath, "-d", destDir], { stdio: "pipe" });
}

export function createZipFromDir(srcDir, zipPath) {
  execFileSync("zip", ["-q", "-r", "-X", zipPath, "."], { cwd: srcDir, stdio: "pipe" });
}

export function walkAndRedactDir(dir, needles) {
  for (const filePath of collectFilesRecursive(dir)) {
    const ext = path.extname(filePath);
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const buffer = readFileSync(filePath);
    if (!isMostlyText(buffer)) continue;
    const redacted = redactTextContent(buffer.toString("utf8"), needles);
    writeFileSync(filePath, redacted, "utf8");
  }
}

export function sanitizeTraceZipInPlace(zipPath, needles) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "mengine-trace-sanitize-"));
  try {
    extractZip(zipPath, tmp);
    walkAndRedactDir(tmp, needles);
    rmSync(zipPath);
    createZipFromDir(tmp, zipPath);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function searchTextForSensitive(text, needles) {
  const kinds = [];
  for (const password of needles.passwords) {
    if (password.length >= 4 && text.includes(password)) kinds.push("password");
  }
  for (const phone of needles.phones) {
    if (phone.length >= 4 && text.includes(phone)) kinds.push("phone");
  }
  if (BEARER_PATTERN.test(text)) kinds.push("bearer");
  BEARER_PATTERN.lastIndex = 0;
  if (JWT_PATTERN.test(text)) kinds.push("jwt");
  JWT_PATTERN.lastIndex = 0;
  return kinds;
}

export function searchExtractedDir(dir, needles) {
  const hits = [];
  for (const filePath of collectFilesRecursive(dir)) {
    const ext = path.extname(filePath);
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const buffer = readFileSync(filePath);
    if (!isMostlyText(buffer)) continue;
    const kinds = searchTextForSensitive(buffer.toString("utf8"), needles);
    if (kinds.length > 0) {
      hits.push({ file: filePath, kinds: [...new Set(kinds)] });
    }
  }
  return hits;
}

export function inspectTraceZip(zipPath, needles) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "mengine-trace-inspect-"));
  try {
    extractZip(zipPath, tmp);
    return searchExtractedDir(tmp, needles);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}