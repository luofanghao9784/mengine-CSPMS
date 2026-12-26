import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { resolve } from "node:path"
import type { Plugin } from "vite"

interface DemoAccount {
  phone: string
  password: string
}

async function readAccounts(file: string) {
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    // 两套模拟数据可以分别初始化。
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
}

async function localAccounts() {
  const seed = await readAccounts(resolve(homedir(), ".local/share/cspms-demo/accounts.json"))
  const flow = await readAccounts(resolve(import.meta.dirname, "../../../.tmp/demo-flow-1215/state.json"))
  const accounts = new Map<string, DemoAccount>()
  for (const account of seed.accounts ?? []) {
    accounts.set(account.key, account)
  }
  for (const key of ["admin", "chief", "prof", "ro"]) {
    if (flow[key]) accounts.set(key, flow[key])
  }
  return accounts
}

export function localDemoLogin(apiPort: string): Plugin {
  return {
    name: "local-demo-login",
    apply: (_config, env) => env.command === "serve" && env.mode === "development",
    configureServer(server) {
      server.middlewares.use("/__local-demo", async (request, response) => {
        response.setHeader("Cache-Control", "no-store")
        const host = request.headers.host ?? ""
        const remote = request.socket.remoteAddress
        const local = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1"
        if (
          !local ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ||
          request.headers.origin !== "http://" + host ||
          request.method !== "POST"
        ) {
          response.writeHead(403).end()
          return
        }

        response.setHeader("Content-Type", "application/json")
        try {
          const accounts = await localAccounts()
          if (request.url === "/roles") {
            response.end(JSON.stringify([...accounts.keys()]))
            return
          }
          const account = accounts.get(request.url?.slice(1) ?? "")
          if (!account) {
            response.writeHead(404).end()
            return
          }
          // 账号口令只在本机服务之间传递，登录和权限判断仍由原接口负责。
          const login = await fetch("http://127.0.0.1:" + apiPort + "/auth/login", {
            method: "POST",
            redirect: "error",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phone: account.phone, password: account.password, remember: false }),
          })
          if (!login.ok) {
            response.writeHead(login.status).end()
            return
          }
          const { token } = await login.json() as { token: string }
          response.end(JSON.stringify({ token }))
        } catch {
          response.writeHead(503).end()
        }
      })
    },
  }
}
