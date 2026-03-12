import { existsSync } from "node:fs";
import { runCommand } from "../utils/command.js";

export function querySqliteJson<T>(dbPath: string, sql: string, timeoutMs = 5000): T[] {
  if (!existsSync(dbPath)) {
    return [];
  }

  const result = runCommand("sqlite3", ["-json", dbPath, sql], timeoutMs);

  if (result.code !== 0 || !result.stdout.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(result.stdout) as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
