import { redactForLog } from "@mengine/shared"

export function logWorkspaceNavigationFailure(context: string, cause: unknown): void {
  const error = cause instanceof Error ? cause : new Error(context, { cause })
  console.error("[workspace]", redactForLog({ context, message: error.message, name: error.name }))
}