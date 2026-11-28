/**
 * 在 CI 上传 trace 前自检：在 test-results 内搜索凭据文件中的口令字面量，命中则失败。
 */
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { createInterface } from "node:readline"
import path from "node:path"
import process from "node:process"

const RESULTS_DIR = path.resolve(process.cwd(), "e2e/test-results")
const CREDENTIALS_FILE = process.env.SEED_CREDENTIALS_FILE

function collectPasswords(credentialsPath) {
  const raw = readFileSync(credentialsPath, "utf8")
  const doc = JSON.parse(raw)
  if (!Array.isArray(doc.accounts)) {
    throw new Error("凭据文件格式无效")
  }
  return doc.accounts
    .map((item) => item?.password)
    .filter((value) => typeof value === "string" && value.length > 0)
}

function collectFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      collectFiles(full, out)
    } else {
      out.push(full)
    }
  }
  return out
}

async function fileContainsNeedle(filePath, needle) {
  if (!needle || needle.length < 4) return false
  const stream = createReadStream(filePath)
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of rl) {
      if (line.includes(needle)) return true
    }
    return false
  } finally {
    stream.destroy()
  }
}

async function main() {
  const files = collectFiles(RESULTS_DIR)
  if (files.length === 0) {
    process.stdout.write("trace 脱敏检查跳过：e2e/test-results 无产物\n")
    return
  }
  if (!CREDENTIALS_FILE) {
    process.stderr.write("存在 Playwright 产物但缺少 SEED_CREDENTIALS_FILE，无法做 trace 脱敏检查\n")
    process.exitCode = 1
    return
  }
  const passwords = collectPasswords(CREDENTIALS_FILE)
  const hits = []
  for (const file of files) {
    for (const password of passwords) {
      if (await fileContainsNeedle(file, password)) {
        hits.push({ file, passwordLength: password.length })
      }
    }
  }
  if (hits.length > 0) {
    process.stderr.write(`trace 脱敏检查失败：在产物中发现口令字面量（${hits.length} 处）\n`)
    for (const hit of hits) {
      process.stderr.write(`- ${hit.file}（口令长度 ${hit.passwordLength}）\n`)
    }
    process.exitCode = 1
    return
  }
  process.stdout.write("trace 脱敏检查通过：未在 test-results 中发现种子口令\n")
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`trace 脱敏检查异常：${message}\n`)
  process.exitCode = 1
})