/**
 * F-24a 端到端编排：测试库 → 迁移 → 种子 → API + vite preview → Playwright。
 *
 * 环境变量：
 * - E2E_SKIP_STACK：设为 1 时假定 API 与前端已在运行，只跑 Playwright。
 * - E2E_SKIP_DB：设为 1 时跳过起库（本地已 db:up）。
 */
import { prepareShard, verifyShard } from "./shards.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const DEFAULT_API_PORT = 3199;
const DEFAULT_WEB_PORT = 4173;

const LOCAL_MIGRATOR_PASSWORD = process.env.E2E_DB_MIGRATOR_PASSWORD ?? "local-dev-only-migrator";
const LOCAL_APP_PASSWORD = process.env.E2E_DB_APP_PASSWORD ?? "local-dev-only-app";
const LOCAL_DB_HOST = process.env.E2E_DB_HOST ?? "127.0.0.1";
const LOCAL_DB_PORT = process.env.E2E_DB_PORT ?? "55432";
const LOCAL_DB_NAME = process.env.E2E_DB_NAME ?? "mengine_test";

const migrationUrl =
  process.env.MIGRATION_DATABASE_URL ??
  `postgresql://mengine_migrator:${LOCAL_MIGRATOR_PASSWORD}@${LOCAL_DB_HOST}:${LOCAL_DB_PORT}/${LOCAL_DB_NAME}`;
const databaseUrl =
  process.env.DATABASE_URL ??
  `postgresql://mengine_app:${LOCAL_APP_PASSWORD}@${LOCAL_DB_HOST}:${LOCAL_DB_PORT}/${LOCAL_DB_NAME}`;

const tokenSecret =
  process.env.TOKEN_SECRET ??
  "e2e-only-fake-token-secret-32chars-minimum";

function run(command, args, env = {}, inherit = true) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: inherit ? "inherit" : "pipe",
    });
    child.once("error", (error) => {
      reject(error instanceof Error ? error : new Error(String(error)));
    });
    child.once("close", (code) => resolve(code ?? 1));
  });
}

function isHttpProbeRetryableError(error) {
  if (!(error instanceof Error)) {
    return false;
  }
  if (error.name === "AbortError" || error.name === "TimeoutError") {
    return true;
  }
  const cause = error.cause;
  if (cause instanceof Error) {
    const code =
      "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
    if (
      code === "ECONNREFUSED" ||
      code === "ECONNRESET" ||
      code === "ENOTFOUND" ||
      code === "ETIMEDOUT" ||
      code === "EHOSTUNREACH"
    ) {
      return true;
    }
  }
  const message = error.message.toLowerCase();
  if (message.includes("fetch failed") || message.includes("network")) {
    return true;
  }
  return false;
}

async function waitForHttp(url, label, attempts = 60) {
  for (let index = 0; index < attempts; index += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch (error) {
      if (!isHttpProbeRetryableError(error)) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${label} 在超时内未就绪：${url}`);
}

async function pickFreePort(preferred) {
  const probe = (port) =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(null));
      server.listen(port, "127.0.0.1", () => {
        // 请求端口 0 时要取系统分配的端口，否则浏览器会访问无效地址。
        const address = server.address();
        server.close(() => resolve(address && typeof address !== "string" ? address.port : null));
      });
    });
  const first = await probe(preferred);
  if (first !== null) return first;
  const fallback = await probe(0);
  if (fallback === null) {
    throw new Error("无法分配空闲端口");
  }
  return fallback;
}

async function main() {
  const startedAt = Date.now();
  const skipStack = process.env.E2E_SKIP_STACK === "1";
  const skipDb = process.env.E2E_SKIP_DB === "1";
  const providedCredentials = process.env.SEED_CREDENTIALS_FILE;
  const credentialsPath =
    providedCredentials ??
    path.join(
      await mkdtemp(path.join(os.tmpdir(), "mengine-e2e-creds-")),
      "seed-credentials.json",
    );

  const reportDir = await mkdtemp(path.join(os.tmpdir(), "e2e-shard-"));
  let apiChild;
  let webChild;
  const apiPort = Number(process.env.PORT ?? (await pickFreePort(DEFAULT_API_PORT)));
  const webPort = Number(process.env.WEB_PORT ?? (await pickFreePort(DEFAULT_WEB_PORT)));
  const baseURL = `http://127.0.0.1:${webPort}`;

  const shutdown = async () => {
    await Promise.all([apiChild, webChild].map(async child => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      if (!child.killed) child.kill("SIGTERM");
      await exited;
    }));
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });

  try {
    if (!skipStack) {
      if (!skipDb) {
        const up = await run("docker", [
          "compose",
          "-f",
          "docker-compose.dev.yml",
          "up",
          "-d",
          "--wait",
        ]);
        if (up !== 0) {
          process.exitCode = up;
          return;
        }
      }

      const sharedBuild = await run("pnpm", ["--filter", "@mengine/shared", "build"], {}, true);
      if (sharedBuild !== 0) {
        process.exitCode = sharedBuild;
        return;
      }

      // db:migrate 入口只读 DATABASE_URL；DDL 必须用迁移角色，不能用应用角色。
      const migrate = await run(
        "pnpm",
        ["--filter", "@mengine/api", "db:migrate"],
        { MIGRATION_DATABASE_URL: migrationUrl, DATABASE_URL: migrationUrl },
      );
      if (migrate !== 0) {
        process.exitCode = migrate;
        return;
      }

      const seed = await run(
        "pnpm",
        ["--filter", "@mengine/api", "db:seed"],
        {
          MIGRATION_DATABASE_URL: migrationUrl,
          DATABASE_URL: databaseUrl,
          SEED_DEMO_ENABLED: "1",
          SEED_CREDENTIALS_FILE: credentialsPath,
        },
      );
      if (seed !== 0) {
        process.exitCode = seed;
        return;
      }

      const build = await run("pnpm", ["build"], {
        DATABASE_URL: databaseUrl,
        MIGRATION_DATABASE_URL: migrationUrl,
      });
      if (build !== 0) {
        process.exitCode = build;
        return;
      }

      // 直接管理监听端口的进程，避免只结束 pnpm 后留下孤立的 API 和预览服务。
      apiChild = spawn(process.execPath, ["dist/index.js"], {
        cwd: path.join(REPO_ROOT, "apps/api"),
        env: {
          ...process.env,
          APP_ENV: "test",
          HOST: "127.0.0.1",
          PORT: String(apiPort),
          DATABASE_URL: databaseUrl,
          TOKEN_SECRET: tokenSecret,
        },
        stdio: "inherit",
      });

      webChild = spawn(
        process.execPath,
        ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(webPort)],
        {
          cwd: path.join(REPO_ROOT, "apps/web"),
          env: {
            ...process.env,
            API_PORT: String(apiPort),
            WEB_PORT: String(webPort),
          },
          stdio: "inherit",
        },
      );

      await waitForHttp(`http://127.0.0.1:${apiPort}/readyz`, "API");
      await waitForHttp(baseURL, "前端");
    }

    const playwrightEnv = {
      SEED_CREDENTIALS_FILE: credentialsPath,
      E2E_BASE_URL: process.env.E2E_BASE_URL ?? baseURL,
    };

    const playwrightArgs = ["exec", "playwright", "test", "-c", "e2e/playwright.config.ts"];
    let shard;
    if (process.env.E2E_SHARD) {
      process.env.SEED_CREDENTIALS_FILE = credentialsPath;
      shard = prepareShard(process.env.E2E_SHARD, reportDir);
      playwrightEnv.PLAYWRIGHT_JSON_OUTPUT_FILE = shard.report;
      playwrightArgs.push("--test-list", shard.list, "--reporter=github,list,json");
    }

    const testCode = await run("pnpm", playwrightArgs, playwrightEnv);

    const sanitizeCode = await run(
      "node",
      ["e2e/scripts/sanitize-trace-artifacts.mjs"],
      playwrightEnv,
    );
    const redact = await run("node", ["e2e/scripts/verify-trace-redaction.mjs"], playwrightEnv);
    if (testCode !== 0) {
      process.exitCode = testCode;
    } else if (sanitizeCode !== 0) {
      process.exitCode = sanitizeCode;
    } else if (redact !== 0) {
      process.exitCode = redact;
    } else if (shard) {
      verifyShard(shard);
    }

    const elapsedMs = Date.now() - startedAt;
    process.stdout.write(`e2e 编排总耗时：${elapsedMs} ms\n`);
  } finally {
    await shutdown();
    await rm(reportDir, { recursive: true, force: true });
    if (!providedCredentials && credentialsPath.includes("mengine-e2e-creds-")) {
      await rm(path.dirname(credentialsPath), { recursive: true, force: true });
    }
  }

  // 每次编排都验证端口能立即复用，不碰调用方提供的常驻服务。
  if (!skipStack) {
    for (const port of [apiPort, webPort]) {
      if (await pickFreePort(port) !== port) throw new Error(`测试结束后端口 ${port} 仍被占用`);
    }
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`e2e 编排失败：${message}\n`);
  process.exitCode = 1;
});