export interface LimitWindowSnapshot {
  usedPercent: number | null;
  remainingPercent: number | null;
  windowMinutes: number | null;
  resetAt: number | null;
  resetAfterSeconds: number | null;
}

export interface UsageSnapshot {
  source: "rate_limits" | "threads_only";
  fiveHourSource: "rate_limits" | "derived" | "unavailable";
  planType: string | null;
  allowed: boolean | null;
  limitReached: boolean | null;
  fiveHour: LimitWindowSnapshot;
  weekly: LimitWindowSnapshot;
  totalConsumedTokens: number;
  estimatedFiveHourTokens: number;
  estimatedWeeklyTokens: number;
  lastRateLimitSeenAt: number | null;
}

export interface ProcessInfo {
  pid: number;
  ppid: number;
  stat: string;
  etime: string;
  command: string;
  role: "codex_cli" | "codex_app_server" | "codex_other";
}

export interface ProcessSnapshot {
  collectedAt: number;
  processes: ProcessInfo[];
}

export interface RunningTask {
  id: string;
  name: string;
  type: "agent" | "subagent" | "job" | "task";
  status: string;
  updatedAt: number;
  detail?: string;
}

export interface AgentSnapshot {
  activeAgents: number;
  activeSubagents: number;
  runningTasks: RunningTask[];
  activeJobCount: number;
}

export interface DataSources {
  codexHome: string;
  stateDbPath: string;
  logsDbPath: string;
  historyPath: string;
  tuiLogPath: string;
}

export interface MonitorSnapshot {
  collectedAt: number;
  usage: UsageSnapshot;
  agents: AgentSnapshot;
  processes: ProcessSnapshot;
  sources: DataSources;
  warnings: string[];
}
