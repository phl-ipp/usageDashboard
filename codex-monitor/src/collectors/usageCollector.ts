import type { UsageSnapshot } from "../types.js";
import { extractRateLimitsFromMessages, parseJsonPayloadFromLogMessage } from "../parsers/logParser.js";
import { querySqliteJson } from "./sqlite.js";
import { clampPercent, epochSecondsNow } from "../utils/timeWindow.js";
import { existsSync, readFileSync } from "node:fs";

interface RateLimitRow {
  ts: number;
  message: string;
}

interface ThreadTokenRow {
  total_tokens: number | null;
  tokens_5h: number | null;
  tokens_week: number | null;
}

interface EventTokenRow {
  tokens_5h: number | null;
  tokens_week: number | null;
  event_count: number | null;
  last_event_ts: number | null;
}

interface UsageEventRow {
  ts: number;
  total_tokens: number | null;
}

interface PrimaryRateLimitEntry {
  ts: number;
  usedPercent: number | null;
  windowMinutes: number | null;
  resetAt: number | null;
}

interface RolloutPathRow {
  rollout_path: string;
}

interface SessionRateSnapshot {
  ts: number;
  planType: string | null;
  fiveHour: UsageSnapshot["fiveHour"];
  weekly: UsageSnapshot["weekly"];
}

const RATE_LIMIT_SQL = `
  SELECT ts, message
  FROM logs
  WHERE target = 'codex_api::endpoint::responses_websocket'
    AND message LIKE 'websocket event: {"type":"codex.rate_limits"%'
  ORDER BY ts DESC, ts_nanos DESC
  LIMIT 500;
`;

const TOKEN_FALLBACK_SQL = `
  SELECT
    COALESCE(SUM(tokens_used), 0) AS total_tokens,
    COALESCE(SUM(CASE WHEN updated_at >= strftime('%s','now') - 18000 THEN tokens_used ELSE 0 END), 0) AS tokens_5h,
    COALESCE(SUM(CASE WHEN updated_at >= strftime('%s','now') - 604800 THEN tokens_used ELSE 0 END), 0) AS tokens_week
  FROM threads;
`;

const EVENT_TOKEN_SQL = `
  SELECT
    COALESCE(
      SUM(
        CASE
          WHEN ts >= strftime('%s','now') - 18000
          THEN COALESCE(CAST(json_extract(replace(message, 'websocket event: ', ''), '$.response.usage.total_tokens') AS INTEGER), 0)
          ELSE 0
        END
      ),
      0
    ) AS tokens_5h,
    COALESCE(
      SUM(
        CASE
          WHEN ts >= strftime('%s','now') - 604800
          THEN COALESCE(CAST(json_extract(replace(message, 'websocket event: ', ''), '$.response.usage.total_tokens') AS INTEGER), 0)
          ELSE 0
        END
      ),
      0
    ) AS tokens_week,
    COUNT(*) AS event_count,
    MAX(ts) AS last_event_ts
  FROM logs
  WHERE target = 'codex_api::endpoint::responses_websocket'
    AND message LIKE 'websocket event: {"type":"response.completed"%'
    AND json_valid(replace(message, 'websocket event: ', ''));
`;

const USAGE_EVENT_SQL = `
  SELECT
    ts,
    CAST(json_extract(replace(message, 'websocket event: ', ''), '$.response.usage.total_tokens') AS INTEGER) AS total_tokens
  FROM logs
  WHERE target = 'codex_api::endpoint::responses_websocket'
    AND message LIKE 'websocket event: {"type":"response.completed"%'
    AND json_valid(replace(message, 'websocket event: ', ''))
    AND ts >= strftime('%s','now') - 1209600
  ORDER BY ts ASC;
`;

const ACTIVE_ROLLOUT_PATHS_SQL = `
  SELECT rollout_path
  FROM threads
  WHERE rollout_path IS NOT NULL
    AND rollout_path != ''
  ORDER BY updated_at DESC
  LIMIT 8;
`;

const DEFAULT_WINDOW: UsageSnapshot["fiveHour"] = {
  usedPercent: null,
  remainingPercent: null,
  windowMinutes: null,
  resetAt: null,
  resetAfterSeconds: null
};

function sumTokensInRange(events: UsageEventRow[], startTs: number, endTs: number): number {
  if (endTs <= startTs || events.length === 0) return 0;
  let sum = 0;
  for (const event of events) {
    if (event.ts < startTs) continue;
    if (event.ts > endTs) break;
    sum += Number(event.total_tokens ?? 0);
  }
  return sum;
}

function parsePrimaryRateLimitEntries(rows: RateLimitRow[]): PrimaryRateLimitEntry[] {
  const parsedEntries: PrimaryRateLimitEntry[] = [];

  for (const row of rows) {
    const payload = parseJsonPayloadFromLogMessage(row.message) as {
      type?: string;
      rate_limits?: {
        primary?: {
          used_percent?: number;
          window_minutes?: number;
          reset_at?: number;
        };
      };
    } | null;

    if (!payload || payload.type !== "codex.rate_limits") continue;

    parsedEntries.push({
      ts: row.ts,
      usedPercent: clampPercent(payload.rate_limits?.primary?.used_percent ?? null),
      windowMinutes: payload.rate_limits?.primary?.window_minutes ?? null,
      resetAt: payload.rate_limits?.primary?.reset_at ?? null
    });
  }

  return parsedEntries;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    const lower = sorted[mid - 1];
    const upper = sorted[mid];
    if (lower === undefined || upper === undefined) return null;
    return (lower + upper) / 2;
  }
  return sorted[mid] ?? null;
}

function parseSessionRateLimitsFromRolloutFiles(stateDbPath: string): SessionRateSnapshot | null {
  const rolloutRows = querySqliteJson<RolloutPathRow>(stateDbPath, ACTIVE_ROLLOUT_PATHS_SQL, 3000);
  const uniquePaths: string[] = [];
  for (const row of rolloutRows) {
    if (!row.rollout_path || uniquePaths.includes(row.rollout_path)) continue;
    uniquePaths.push(row.rollout_path);
  }

  let best: SessionRateSnapshot | null = null;

  for (const rolloutPath of uniquePaths) {
    if (!existsSync(rolloutPath)) continue;

    let content = "";
    try {
      content = readFileSync(rolloutPath, "utf8");
    } catch {
      continue;
    }

    const lines = content.split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index];
      if (!line || !line.includes("\"type\":\"token_count\"")) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }

      const entry = parsed as {
        timestamp?: string;
        type?: string;
        payload?: {
          type?: string;
          rate_limits?: {
            plan_type?: string | null;
            primary?: {
              used_percent?: number;
              window_minutes?: number;
              resets_at?: number;
              reset_at?: number;
            };
            secondary?: {
              used_percent?: number;
              window_minutes?: number;
              resets_at?: number;
              reset_at?: number;
            };
          } | null;
        };
      };

      if (entry.type !== "event_msg" || entry.payload?.type !== "token_count" || !entry.payload.rate_limits) {
        continue;
      }

      const ts = entry.timestamp ? Math.floor(Date.parse(entry.timestamp) / 1000) : 0;
      if (!ts || !Number.isFinite(ts)) continue;

      const primaryUsed = clampPercent(entry.payload.rate_limits.primary?.used_percent ?? null);
      const primaryRemaining = primaryUsed === null ? null : clampPercent(100 - primaryUsed);
      const primaryResetAt = entry.payload.rate_limits.primary?.resets_at ?? entry.payload.rate_limits.primary?.reset_at ?? null;
      const primaryResetAfter = primaryResetAt === null ? null : Math.max(0, primaryResetAt - epochSecondsNow());

      const secondaryUsed = clampPercent(entry.payload.rate_limits.secondary?.used_percent ?? null);
      const secondaryRemaining = secondaryUsed === null ? null : clampPercent(100 - secondaryUsed);
      const secondaryResetAt = entry.payload.rate_limits.secondary?.resets_at ?? entry.payload.rate_limits.secondary?.reset_at ?? null;
      const secondaryResetAfter = secondaryResetAt === null ? null : Math.max(0, secondaryResetAt - epochSecondsNow());

      const candidate: SessionRateSnapshot = {
        ts,
        planType: entry.payload.rate_limits.plan_type ?? null,
        fiveHour: {
          usedPercent: primaryUsed,
          remainingPercent: primaryRemaining,
          windowMinutes: entry.payload.rate_limits.primary?.window_minutes ?? null,
          resetAt: primaryResetAt,
          resetAfterSeconds: primaryResetAfter
        },
        weekly: {
          usedPercent: secondaryUsed,
          remainingPercent: secondaryRemaining,
          windowMinutes: entry.payload.rate_limits.secondary?.window_minutes ?? null,
          resetAt: secondaryResetAt,
          resetAfterSeconds: secondaryResetAfter
        }
      };

      if (!best || candidate.ts > best.ts) {
        best = candidate;
      }

      break;
    }
  }

  return best;
}

function estimateFiveHourCapacity(
  entries: PrimaryRateLimitEntry[],
  usageEvents: UsageEventRow[],
  fallbackTokens5h: number
): number | null {
  const capacitySamples: number[] = [];

  for (const entry of entries) {
    if (entry.usedPercent === null || entry.usedPercent <= 0) continue;
    if (entry.windowMinutes === null || entry.windowMinutes <= 0 || entry.resetAt === null) continue;

    const windowSeconds = entry.windowMinutes * 60;
    const windowStart = entry.resetAt - windowSeconds;
    const usedTokensAtSample = sumTokensInRange(usageEvents, windowStart, entry.ts);
    if (usedTokensAtSample <= 0) continue;

    const estimatedCapacity = usedTokensAtSample / (entry.usedPercent / 100);
    if (Number.isFinite(estimatedCapacity) && estimatedCapacity > 1000) {
      capacitySamples.push(estimatedCapacity);
    }
  }

  const historicalMedian = median(capacitySamples);
  if (historicalMedian !== null) {
    return historicalMedian;
  }

  const latest = entries[0];
  if (!latest || latest.usedPercent === null || latest.usedPercent <= 0) return null;
  if (fallbackTokens5h <= 0) return null;
  const fallbackCapacity = fallbackTokens5h / (latest.usedPercent / 100);
  return Number.isFinite(fallbackCapacity) && fallbackCapacity > 1000 ? fallbackCapacity : null;
}

function deriveFiveHourWindowFromUsage(
  entries: PrimaryRateLimitEntry[],
  usageEvents: UsageEventRow[],
  fallbackTokens5h: number,
  now: number
): UsageSnapshot["fiveHour"] | null {
  const latest = entries[0];
  if (!latest || latest.windowMinutes === null || latest.windowMinutes <= 0 || latest.resetAt === null) {
    return null;
  }

  const windowSeconds = latest.windowMinutes * 60;
  const originalResetAt = latest.resetAt;
  let currentResetAt = originalResetAt;
  let rolledWindows = 0;
  if (currentResetAt <= now) {
    const elapsed = now - currentResetAt;
    rolledWindows = Math.floor(elapsed / windowSeconds) + 1;
    currentResetAt += rolledWindows * windowSeconds;
  }

  const currentWindowStart = currentResetAt - windowSeconds;
  const tokensFromEvents = sumTokensInRange(usageEvents, currentWindowStart, now);
  if (rolledWindows > 0 && tokensFromEvents <= 0) {
    return {
      usedPercent: 0,
      remainingPercent: 100,
      windowMinutes: latest.windowMinutes,
      resetAt: currentResetAt,
      resetAfterSeconds: Math.max(0, currentResetAt - now)
    };
  }

  const capacity = estimateFiveHourCapacity(entries, usageEvents, fallbackTokens5h);
  const snapshotTokens = capacity !== null && latest.usedPercent !== null
    ? (capacity * latest.usedPercent) / 100
    : fallbackTokens5h;
  const currentWindowTokens = tokensFromEvents > 0
    ? tokensFromEvents
    : (rolledWindows > 0 ? 0 : snapshotTokens);

  const usedPercent = capacity !== null && capacity > 0
    ? clampPercent((currentWindowTokens / capacity) * 100)
    : null;
  const remainingPercent = usedPercent === null ? null : clampPercent(100 - usedPercent);

  return {
    usedPercent,
    remainingPercent,
    windowMinutes: latest.windowMinutes,
    resetAt: currentResetAt,
    resetAfterSeconds: Math.max(0, currentResetAt - now)
  };
}

export function collectUsageSnapshot(stateDbPath: string, logsDbPath: string): UsageSnapshot {
  const now = epochSecondsNow();
  const threadTokenRows = querySqliteJson<ThreadTokenRow>(stateDbPath, TOKEN_FALLBACK_SQL, 3500);
  const threadTotals = threadTokenRows[0] ?? {
    total_tokens: 0,
    tokens_5h: 0,
    tokens_week: 0
  };

  const stateEventRows = querySqliteJson<EventTokenRow>(stateDbPath, EVENT_TOKEN_SQL, 4000);
  const stateEventTotals = stateEventRows[0] ?? {
    tokens_5h: 0,
    tokens_week: 0,
    event_count: 0,
    last_event_ts: null
  };
  const logsEventRows = stateEventTotals.event_count && stateEventTotals.event_count > 0
    ? []
    : querySqliteJson<EventTokenRow>(logsDbPath, EVENT_TOKEN_SQL, 4000);
  const eventTotals = stateEventTotals.event_count && stateEventTotals.event_count > 0
    ? stateEventTotals
    : (logsEventRows[0] ?? stateEventTotals);

  const stateUsageEvents = querySqliteJson<UsageEventRow>(stateDbPath, USAGE_EVENT_SQL, 5000);
  const usageEvents = stateUsageEvents.length > 0
    ? stateUsageEvents
    : querySqliteJson<UsageEventRow>(logsDbPath, USAGE_EVENT_SQL, 5000);

  const hasFreshEventUsage = eventTotals.last_event_ts !== null && now - eventTotals.last_event_ts <= 20 * 60;
  const estimatedFiveHourTokens = hasFreshEventUsage
    ? Number(eventTotals.tokens_5h ?? 0)
    : Number(threadTotals.tokens_5h ?? 0);
  const estimatedWeeklyTokens = hasFreshEventUsage
    ? Number(eventTotals.tokens_week ?? 0)
    : Number(threadTotals.tokens_week ?? 0);

  const stateRateRows = querySqliteJson<RateLimitRow>(stateDbPath, RATE_LIMIT_SQL, 4000);
  const logsRateRows = stateRateRows.length === 0
    ? querySqliteJson<RateLimitRow>(logsDbPath, RATE_LIMIT_SQL, 4000)
    : [];
  const sessionRate = parseSessionRateLimitsFromRolloutFiles(stateDbPath);

  const rateRows = stateRateRows.length > 0 ? stateRateRows : logsRateRows;
  const parsed = extractRateLimitsFromMessages(rateRows.map((row) => row.message));
  const primaryEntries = parsePrimaryRateLimitEntries(rateRows);
  if (sessionRate) {
    primaryEntries.unshift({
      ts: sessionRate.ts,
      usedPercent: sessionRate.fiveHour.usedPercent,
      windowMinutes: sessionRate.fiveHour.windowMinutes,
      resetAt: sessionRate.fiveHour.resetAt
    });
  }

  const apiRateTs = rateRows[0]?.ts ?? null;
  const sessionRateIsNewer = sessionRate !== null && (apiRateTs === null || sessionRate.ts > apiRateTs);
  const effectiveRateTs = sessionRateIsNewer ? sessionRate.ts : apiRateTs;
  const effectiveFiveHour = sessionRateIsNewer
    ? sessionRate.fiveHour
    : (parsed
      ? {
          usedPercent: parsed.usedPercent,
          remainingPercent: parsed.remainingPercent,
          windowMinutes: parsed.windowMinutes,
          resetAt: parsed.resetAt,
          resetAfterSeconds: parsed.resetAfterSeconds
        }
      : null);
  const effectiveWeekly = sessionRateIsNewer ? sessionRate.weekly : (parsed ? parsed.weekly : null);
  const effectivePlanType = sessionRateIsNewer
    ? (sessionRate.planType ?? parsed?.meta.planType ?? null)
    : (parsed?.meta.planType ?? null);

  const derivedFiveHour = deriveFiveHourWindowFromUsage(primaryEntries, usageEvents, Number(threadTotals.tokens_5h ?? 0), now);
  const rateLimitAgeSeconds = effectiveRateTs ? Math.max(0, now - effectiveRateTs) : null;
  const shouldUseDerivedFiveHour = derivedFiveHour !== null && (rateLimitAgeSeconds === null || rateLimitAgeSeconds > 10 * 60);

  if (!effectiveFiveHour || !effectiveWeekly) {
    return {
      source: "threads_only",
      fiveHourSource: shouldUseDerivedFiveHour ? "derived" : "unavailable",
      planType: null,
      allowed: null,
      limitReached: null,
      fiveHour: shouldUseDerivedFiveHour ? derivedFiveHour : { ...DEFAULT_WINDOW },
      weekly: { ...DEFAULT_WINDOW },
      totalConsumedTokens: Number(threadTotals.total_tokens ?? 0),
      estimatedFiveHourTokens,
      estimatedWeeklyTokens,
      lastRateLimitSeenAt: null
    };
  }

  return {
    source: "rate_limits",
    fiveHourSource: shouldUseDerivedFiveHour ? "derived" : "rate_limits",
    planType: effectivePlanType,
    allowed: parsed?.meta.allowed ?? null,
    limitReached: parsed?.meta.limitReached ?? null,
    fiveHour: shouldUseDerivedFiveHour ? derivedFiveHour : effectiveFiveHour,
    weekly: effectiveWeekly,
    totalConsumedTokens: Number(threadTotals.total_tokens ?? 0),
    estimatedFiveHourTokens,
    estimatedWeeklyTokens,
    lastRateLimitSeenAt: effectiveRateTs
  };
}
