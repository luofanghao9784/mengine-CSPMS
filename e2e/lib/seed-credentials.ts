import { readFileSync } from "node:fs"

export interface SeedCredentialEntry {
  readonly key: string
  readonly phone: string
  readonly password: string
  readonly expectedLandingPath: string
}

interface SeedCredentialsDocument {
  readonly version: 1
  readonly accounts: readonly SeedCredentialEntry[]
}

function parseCredentials(raw: string): SeedCredentialsDocument {
  const parsed: unknown = JSON.parse(raw)
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as SeedCredentialsDocument).version !== 1 ||
    !Array.isArray((parsed as SeedCredentialsDocument).accounts)
  ) {
    throw new Error("凭据文件格式无效")
  }
  return parsed as SeedCredentialsDocument
}

export function loadSeedCredentials(): SeedCredentialsDocument {
  const path = process.env.SEED_CREDENTIALS_FILE
  if (path === undefined || path.length === 0) {
    throw new Error("缺少环境变量 SEED_CREDENTIALS_FILE")
  }
  const raw = readFileSync(path, "utf8")
  return parseCredentials(raw)
}

export function accountByKey(key: string, doc: SeedCredentialsDocument): SeedCredentialEntry {
  const found = doc.accounts.find((entry) => entry.key === key)
  if (found === undefined) {
    throw new Error(`凭据文件中不存在账号键：${key}`)
  }
  return found
}