import type { RunningTask, UsageSnapshot } from "../types.js";
import { clampPercent } from "../utils/timeWindow.js";

interface RateLimitsPayload {
  type?: string;
  plan_type?: string;
  rate_limits?: {
    allowed?: boolean;
    limit_reached?: boolean;
    primary?: {
      used_percent?: number;
      window_minutes?: number;
      reset_at?: number;
      reset_after_seconds?: number;
    };
    secondary?: {
      used_percent?: number;
      window_minutes?: number;
      reset_at?: number;
      reset_after_seconds?: number;
    };
  };
}

export function parseJsonPayloadFromLogMessage(message: string): unknown | null {
  const jsonStart = message.indexOf("{");
  if (jsonStart === -1) return null;

  const raw = message.slice(jsonStart);
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function extractRateLimitsFromMessages(messages: string[]): UsageSnapshot["fiveHour"] & { weekly: UsageSnapshot["weekly"]; meta: { planType: string | null; allowed: boolean | null; limitReached: boolean | null } } | null {
  for (const message of messages) {
    const parsed = parseJsonPayloadFromLogMessage(message) as RateLimitsPayload | null;
    if (!parsed || parsed.type !== "codex.rate_limits") continue;

    const primaryUsed = clampPercent(parsed.rate_limits?.primary?.used_percent ?? null);
    const secondaryUsed = clampPercent(parsed.rate_limits?.secondary?.used_percent ?? null);

    const fiveHourRemaining = primaryUsed === null ? null : 100 - primaryUsed;
    const weeklyRemaining = secondaryUsed === null ? null : 100 - secondaryUsed;

    return {
      usedPercent: primaryUsed,
      remainingPercent: clampPercent(fiveHourRemaining),
      windowMinutes: parsed.rate_limits?.primary?.window_minutes ?? null,
      resetAt: parsed.rate_limits?.primary?.reset_at ?? null,
      resetAfterSeconds: parsed.rate_limits?.primary?.reset_after_seconds ?? null,
      weekly: {
        usedPercent: secondaryUsed,
        remainingPercent: clampPercent(weeklyRemaining),
        windowMinutes: parsed.rate_limits?.secondary?.window_minutes ?? null,
        resetAt: parsed.rate_limits?.secondary?.reset_at ?? null,
        resetAfterSeconds: parsed.rate_limits?.secondary?.reset_after_seconds ?? null
      },
      meta: {
        planType: parsed.plan_type ?? null,
        allowed: parsed.rate_limits?.allowed ?? null,
        limitReached: parsed.rate_limits?.limit_reached ?? null
      }
    };
  }

  return null;
}

export function extractTaskHintsFromLogLines(lines: string[], nowEpochSeconds: number): RunningTask[] {
  const hints: RunningTask[] = [];

  const spawnAgentPattern = /ToolCall:\s+spawn_agent\s+\{[^\n]*"agent_type":"([^"]+)"/;
  const updatePlanPattern = /ToolCall:\s+update_plan\s+\{[^\n]*"status":"([^"]+)"/;

  for (const line of lines) {
    const spawnMatch = line.match(spawnAgentPattern);
    if (spawnMatch) {
      hints.push({
        id: `log-spawn-${hints.length}`,
        name: `spawn ${spawnMatch[1]}`,
        type: "task",
        status: "running",
        updatedAt: nowEpochSeconds,
        detail: "from log stream"
      });
      continue;
    }

    const planMatch = line.match(updatePlanPattern);
    if (planMatch) {
      hints.push({
        id: `log-plan-${hints.length}`,
        name: "plan-update",
        type: "task",
        status: planMatch[1] ?? "active",
        updatedAt: nowEpochSeconds,
        detail: "from update_plan"
      });
    }
  }

  return hints;
}
