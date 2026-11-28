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
  it("上传步骤仅在脱敏与自检成功且 job 失败时执行", () => {
    const content = readFileSync(CI_YML, "utf8");
    expect(content).toContain("id: redaction-sanitize");
    expect(content).toContain("id: redaction-verify");
    expect(content).toMatch(
      /上传 Playwright 产物[\s\S]*?if:\s*failure\(\)\s*&&\s*steps\.redaction-sanitize\.outcome\s*==\s*'success'\s*&&\s*steps\.redaction-verify\.outcome\s*==\s*'success'/u,
    );
  });
});