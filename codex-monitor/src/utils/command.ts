import { spawnSync } from "node:child_process";

export class CommandError extends Error {
  constructor(
    message: string,
    public readonly command: string,
    public readonly stderr: string,
    public readonly code: number | null
  ) {
    super(message);
  }
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
}

export function runCommand(command: string, args: string[], timeoutMs = 5000): CommandResult {
  const result = spawnSync(command, args, {
    encoding: "utf-8",
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024
  });

  if (result.error) {
    throw new CommandError(
      `Failed to execute ${command}: ${result.error.message}`,
      command,
      result.stderr ?? "",
      result.status
    );
  }

  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    code: result.status
  };
}

export function runCommandOrNull(command: string, args: string[], timeoutMs = 5000): CommandResult | null {
  try {
    return runCommand(command, args, timeoutMs);
  } catch {
    return null;
  }
}
