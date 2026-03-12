import type { MonitorSnapshot } from "../types.js";
import { formatLocalTime, formatNumber } from "../utils/timeWindow.js";

interface RenderOptions {
  width: number;
  color: boolean;
}

const ANSI = {
  reset: "\u001b[0m",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  red: "\u001b[31m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  cyan: "\u001b[36m"
} as const;

function paint(text: string, color: keyof typeof ANSI, enabled: boolean): string {
  if (!enabled) return text;
  return `${ANSI[color]}${text}${ANSI.reset}`;
}

function paintBold(text: string, enabled: boolean): string {
  if (!enabled) return text;
  return `${ANSI.bold}${text}${ANSI.reset}`;
}

function progressBar(percent: number | null, width = 22): string {
  if (percent === null) {
    return `[${"-".repeat(width)}] n/a`;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  const bar = `${"#".repeat(filled)}${"-".repeat(width - filled)}`;
  return `[${bar}] ${clamped}%`;
}

function labelValue(label: string, value: string, width: number): string {
  const gap = Math.max(2, width - label.length - value.length);
  return `${label}${" ".repeat(gap)}${value}`;
}

function remainingColor(remainingPercent: number | null): keyof typeof ANSI {
  if (remainingPercent === null) return "cyan";
  if (remainingPercent <= 15) return "red";
  if (remainingPercent <= 35) return "yellow";
  return "green";
}

function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return text.slice(0, max);
  return `${text.slice(0, max - 1)}...`;
}

export function renderDashboard(snapshot: MonitorSnapshot, options: RenderOptions): string {
  const width = Math.max(72, options.width || 100);
  const innerWidth = width - 2;
  const lines: string[] = [];

  const usage = snapshot.usage;
  const agents = snapshot.agents;

  const fiveHourRemainingColor = remainingColor(usage.fiveHour.remainingPercent);
  const weeklyRemainingColor = remainingColor(usage.weekly.remainingPercent);

  const border = "-".repeat(width);

  lines.push(border);
  lines.push(paintBold("CODEX MONITOR", options.color));
  lines.push(border);
  lines.push("");

  lines.push(paintBold("Usage", options.color));
  lines.push(
    labelValue(
      "5h Window Remaining:",
      paint(
        usage.fiveHour.remainingPercent === null ? "n/a" : `${usage.fiveHour.remainingPercent}%`,
        fiveHourRemainingColor,
        options.color
      ),
      innerWidth
    )
  );
  lines.push(labelValue("  5h Progress:", progressBar(usage.fiveHour.usedPercent), innerWidth));
  lines.push(
    labelValue(
      "Weekly Remaining:",
      paint(
        usage.weekly.remainingPercent === null ? "n/a" : `${usage.weekly.remainingPercent}%`,
        weeklyRemainingColor,
        options.color
      ),
      innerWidth
    )
  );
  lines.push(labelValue("  Weekly Progress:", progressBar(usage.weekly.usedPercent), innerWidth));
  lines.push(labelValue("Total Consumed:", `${formatNumber(usage.totalConsumedTokens)} tokens`, innerWidth));
  lines.push(labelValue("Est. 5h Tokens:", `${formatNumber(usage.estimatedFiveHourTokens)} tokens`, innerWidth));
  lines.push(labelValue("Est. Weekly Tokens:", `${formatNumber(usage.estimatedWeeklyTokens)} tokens`, innerWidth));
  lines.push(labelValue("5h Reset:", usage.fiveHour.resetAt ? formatLocalTime(usage.fiveHour.resetAt) : "n/a", innerWidth));
  lines.push(labelValue("Weekly Reset:", usage.weekly.resetAt ? formatLocalTime(usage.weekly.resetAt) : "n/a", innerWidth));

  lines.push("");
  lines.push(paintBold("Agents", options.color));
  lines.push(labelValue("Active Agents:", `${agents.activeAgents}`, innerWidth));
  lines.push(labelValue("Active Subagents:", `${agents.activeSubagents}`, innerWidth));
  lines.push(labelValue("Active Jobs:", `${agents.activeJobCount}`, innerWidth));

  lines.push("");
  lines.push(paintBold("Running Tasks", options.color));
  if (agents.runningTasks.length === 0) {
    lines.push("- no running tasks detected");
  } else {
    const taskLineBudget = Math.max(40, innerWidth - 2);
    for (const task of agents.runningTasks.slice(0, 12)) {
      const raw = `${task.name} : ${task.status}`;
      const withDetail = task.detail ? `${raw} (${task.detail})` : raw;
      lines.push(`- ${shorten(withDetail, taskLineBudget)}`);
    }
  }

  if (snapshot.warnings.length > 0) {
    lines.push("");
    lines.push(paintBold("Warnings", options.color));
    for (const warning of snapshot.warnings.slice(0, 4)) {
      lines.push(`- ${paint(warning, "yellow", options.color)}`);
    }
  }

  lines.push(border);
  lines.push(paint("ctrl+c to quit", "dim", options.color));

  return lines.join("\n");
}
