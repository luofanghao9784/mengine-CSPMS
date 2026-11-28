import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  inspectTraceZip,
  loadCredentialNeedles,
  sanitizeTraceZipInPlace,
} from "./trace-redaction-shared.mjs";

function createZipWithSensitive(payload, needles) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "trace-fixture-"));
  const inner = path.join(dir, "inner");
  mkdirSync(inner, { recursive: true });
  writeFileSync(path.join(inner, "sample.trace"), payload, "utf8");
  const zipPath = path.join(dir, "trace.zip");
  execFileSync("zip", ["-q", "-r", zipPath, "inner"], { cwd: dir, stdio: "pipe" });
  const credPath = path.join(dir, "creds.json");
  writeFileSync(
    credPath,
    JSON.stringify({
      version: 1,
      accounts: [
        {
          key: "t",
          phone: needles.phone,
          password: needles.password,
          expectedLandingPath: "/login",
        },
      ],
    }),
    "utf8",
  );
  return { dir, zipPath, credPath };
}

describe("trace 脱敏脚本", () => {
  it("反向：未脱敏 trace.zip 解压后应检出敏感字面量", () => {
    const needles = { password: "ci-redact-pass-demo", phone: "10000009999" };
    const payload = JSON.stringify({
      method: "keyboardType",
      params: { text: needles.password },
      phone: needles.phone,
      header: `authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig`,
    });
    const { dir, zipPath, credPath } = createZipWithSensitive(payload, needles);
    try {
      const loaded = loadCredentialNeedles(credPath);
      const hits = inspectTraceZip(zipPath, loaded);
      expect(hits.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("正向：脱敏后 trace.zip 应通过解压检索", () => {
    const needles = { password: "ci-redact-pass-demo", phone: "10000009999" };
    const payload = JSON.stringify({
      method: "keyboardType",
      params: { text: needles.password },
      phone: needles.phone,
      header: "authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sig",
    });
    const { dir, zipPath, credPath } = createZipWithSensitive(payload, needles);
    try {
      const loaded = loadCredentialNeedles(credPath);
      sanitizeTraceZipInPlace(zipPath, loaded);
      const hits = inspectTraceZip(zipPath, loaded);
      expect(hits).toEqual([]);
      const raw = readFileSync(zipPath);
      expect(raw.includes(needles.password)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});