import type { ProcessInfo, ProcessSnapshot } from "../types.js";
import { epochSecondsNow } from "../utils/timeWindow.js";
import { runCommandOrNull } from "../utils/command.js";

const PROCESS_PATTERN = /(node\s+\/opt\/homebrew\/bin\/codex|@openai\/codex|openai\.chatgpt.*codex|\/codex app-server|codex\/codex|\bcodex\b)/i;

export function collectProcessSnapshot(): ProcessSnapshot {
  const result = runCommandOrNull("ps", ["-axo", "pid,ppid,stat,etime,command"], 2500);

  if (!result || result.code !== 0) {
    return {
      collectedAt: epochSecondsNow(),
      processes: []
    };
  }

  const lines = result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length <= 1) {
    return {
      collectedAt: epochSecondsNow(),
      processes: []
    };
  }

  const processes: ProcessInfo[] = [];

  for (const line of lines.slice(1)) {
    const match = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/);
    if (!match) continue;

    const command = match[5] ?? "";
    if (!PROCESS_PATTERN.test(command)) continue;

    const role: ProcessInfo["role"] = /app-server/i.test(command)
      ? "codex_app_server"
      : /codex/i.test(command)
        ? "codex_cli"
        : "codex_other";

    processes.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      stat: match[3] ?? "",
      etime: match[4] ?? "",
      command,
      role
    });
  }

  return {
    collectedAt: epochSecondsNow(),
    processes
  };
}
