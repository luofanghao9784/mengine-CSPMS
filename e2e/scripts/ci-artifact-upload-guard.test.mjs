import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const CI_YML = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".github/workflows/ci.yml",
);

describe("CI e2e artifact 上传守卫", () => {
  it("两个浏览器分片在执行前为后续脱敏步骤保留同一份凭据路径", () => {
    const content = readFileSync(CI_YML, "utf8");
    const start = content.indexOf("steps: &browser-steps");
    const second = content.indexOf("  e2e-shard-2:");
    expect(start).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(start);
    expect(content.slice(second)).toContain("steps: *browser-steps");
    const steps = content.slice(start, second);
    const prepare = steps.indexOf('echo "SEED_CREDENTIALS_FILE=${cred_dir}/seed-credentials.json" >> "$GITHUB_ENV"');
    expect(prepare).toBeGreaterThan(steps.indexOf("cred_dir=$(mktemp -d)"));
    expect(steps.indexOf("cred_dir=$(mktemp -d)")).toBeGreaterThan(0);
    expect(steps.indexOf("pnpm e2e")).toBeGreaterThan(prepare);
    expect(steps.indexOf("id: redaction-sanitize")).toBeGreaterThan(steps.indexOf("pnpm e2e"));
    expect(steps.indexOf("id: redaction-verify")).toBeGreaterThan(steps.indexOf("id: redaction-sanitize"));
  });

  it("两个浏览器分片共用无头浏览器缓存，避免每次执行都更新系统依赖", () => {
    const content = readFileSync(CI_YML, "utf8");
    const steps = content.slice(content.indexOf("steps: &browser-steps"), content.indexOf("  e2e-shard-2:"));
    expect(steps).toContain("~/.cache/ms-playwright");
    expect(steps).toContain("~/.local/share/fonts/cspms");
    expect(steps).toContain("pnpm exec playwright install chromium --only-shell");
    expect(steps).not.toMatch(/--with-deps|playwright install-deps|apt-get/u);
    expect(steps.indexOf("chromium.launch()")).toBeGreaterThan(steps.indexOf("--only-shell"));
    expect(steps.indexOf("pnpm e2e")).toBeGreaterThan(steps.indexOf("chromium.launch()"));
  });

  it("上传步骤仅在脱敏与自检成功且 job 失败时执行", () => {
    const content = readFileSync(CI_YML, "utf8");
    expect(content).toContain("id: redaction-sanitize");
    expect(content).toContain("id: redaction-verify");
    expect(content).toMatch(
      /上传 Playwright 产物[\s\S]*?if:\s*failure\(\)\s*&&\s*steps\.redaction-sanitize\.outcome\s*==\s*'success'\s*&&\s*steps\.redaction-verify\.outcome\s*==\s*'success'/u,
    );
  });
});
