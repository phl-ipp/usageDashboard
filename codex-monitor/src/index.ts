#!/usr/bin/env node

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DataSources, MonitorSnapshot } from "./types.js";
import { collectAgentSnapshot } from "./collectors/agentCollector.js";
import { collectProcessSnapshot } from "./collectors/processCollector.js";
import { collectUsageSnapshot } from "./collectors/usageCollector.js";
import { renderDashboard } from "./ui/dashboard.js";
import { epochSecondsNow, secondsSince } from "./utils/timeWindow.js";

interface CliOptions {
  codexHome: string;
  intervalMs: number;
  once: boolean;
  color: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const defaultCodexHome = path.join(os.homedir(), ".codex");

  let codexHome = defaultCodexHome;
  let intervalMs = 1500;
  let once = false;
  let color = Boolean(process.stdout.isTTY);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--codex-home" && argv[index + 1]) {
      codexHome = path.resolve(argv[index + 1] ?? defaultCodexHome);
      index += 1;
      continue;
    }

    if (arg === "--interval" && argv[index + 1]) {
      const parsed = Number(argv[index + 1]);
      if (Number.isFinite(parsed) && parsed >= 500) {
        intervalMs = Math.floor(parsed);
      }
      index += 1;
      continue;
    }

    if (arg === "--once") {
      once = true;
      continue;
    }

    if (arg === "--no-color") {
      color = false;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }
  }

  return {
    codexHome,
    intervalMs,
    once,
    color
  };
}

function printHelp(): void {
  process.stdout.write(`codex-monitor\n\n`);
  process.stdout.write(`Usage:\n`);
  process.stdout.write(`  codex-monitor [--codex-home <path>] [--interval <ms>] [--once] [--no-color]\n\n`);
  process.stdout.write(`Options:\n`);
  process.stdout.write(`  --codex-home   Override default ~/.codex path\n`);
  process.stdout.write(`  --interval     Refresh interval in milliseconds (default 1500)\n`);
  process.stdout.write(`  --once         Render once and exit\n`);
  process.stdout.write(`  --no-color     Disable ANSI colors\n`);
}

function resolveSources(codexHome: string): DataSources {
  return {
    codexHome,
    stateDbPath: path.join(codexHome, "state_5.sqlite"),
    logsDbPath: path.join(codexHome, "logs_1.sqlite"),
    historyPath: path.join(codexHome, "history.jsonl"),
    tuiLogPath: path.join(codexHome, "log", "codex-tui.log")
  };
}

function collectSnapshot(sources: DataSources): MonitorSnapshot {
  const now = epochSecondsNow();
  const warnings: string[] = [];

  if (!existsSync(sources.stateDbPath)) {
    warnings.push(`Missing state DB: ${sources.stateDbPath}`);
  }

  if (!existsSync(sources.tuiLogPath)) {
    warnings.push(`Missing TUI log: ${sources.tuiLogPath}`);
  }

  const usage = collectUsageSnapshot(sources.stateDbPath, sources.logsDbPath);
  const processes = collectProcessSnapshot();
  const agents = collectAgentSnapshot(sources.stateDbPath, sources.tuiLogPath, processes);

  if (usage.lastRateLimitSeenAt && secondsSince(usage.lastRateLimitSeenAt, now) > 6 * 60 * 60) {
    if (usage.fiveHourSource === "derived") {
      warnings.push("Latest codex.rate_limits event is older than 6h. Weekly percentages may be stale.");
    } else {
      warnings.push("Latest codex.rate_limits event is older than 6h. Percentages may be stale.");
    }
  }

  return {
    collectedAt: now,
    usage,
    agents,
    processes,
    sources,
    warnings
  };
}

function renderSnapshot(snapshot: MonitorSnapshot, useColor: boolean): void {
  const width = process.stdout.columns || 100;
  const output = renderDashboard(snapshot, {
    width,
    color: useColor
  });

  if (process.stdout.isTTY) {
    process.stdout.write("\u001b[2J\u001b[H");
  }

  process.stdout.write(`${output}\n`);
}

function setupCursorCleanup(): void {
  if (!process.stdout.isTTY) return;
  process.stdout.write("\u001b[?25l");

  const cleanup = () => {
    process.stdout.write("\u001b[?25h");
  };

  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });

  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });

  process.on("exit", cleanup);
}

function main(): void {
  const options = parseCliArgs(process.argv.slice(2));
  const sources = resolveSources(options.codexHome);

  setupCursorCleanup();

  let latestSnapshot = collectSnapshot(sources);
  renderSnapshot(latestSnapshot, options.color);

  if (options.once) {
    return;
  }

  let polling = false;

  const tick = () => {
    if (polling) return;

    polling = true;
    try {
      latestSnapshot = collectSnapshot(sources);
      renderSnapshot(latestSnapshot, options.color);
    } finally {
      polling = false;
    }
  };

  const interval = setInterval(tick, options.intervalMs);

  process.on("resize", () => {
    renderSnapshot(latestSnapshot, options.color);
  });

  process.on("SIGINT", () => clearInterval(interval));
  process.on("SIGTERM", () => clearInterval(interval));
}

main();
