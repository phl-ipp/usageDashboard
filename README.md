# codex-monitor

Realtime terminal dashboard for local Codex CLI usage and agent activity.

## Features

- Live 5h usage window remaining (`5h Window Remaining` + progress bar)
- Live weekly usage window remaining
- Estimated token usage for 5h and weekly windows
- Total consumed tokens
- Active agents, subagents, and active job count
- Running tasks list (threads, jobs, and log-derived hints)
- Warning panel when rate-limit data is stale

## How It Gets Data

By default, data is read from `~/.codex`:

- `state_5.sqlite` (threads, jobs, agent metadata, rollout paths)
- `logs_1.sqlite` (fallback for rate-limit and response usage events)
- `sessions/**/*.jsonl` via `threads.rollout_path` (fresh `token_count.rate_limits`)
- `log/codex-tui.log` (task hints from recent log lines)

Usage/rate-limit resolution priority:

1. Fresh `token_count.rate_limits` from active session rollout files
2. `codex.rate_limits` websocket events in SQLite logs
3. Derived 5h window fallback from recent usage patterns (only when direct 5h rate-limit data is stale)

## Requirements

- Node.js `>=20`
- Local Codex state under `~/.codex` (or custom path via `--codex-home`)

## Quick Start

```bash
cd codex-monitor
npm install
npm run build
node dist/index.js
```

One-shot render (no live refresh):

```bash
node dist/index.js --once --no-color
```

## CLI

```bash
node dist/index.js --help
```

Available options:

- `--codex-home <path>` Override default `~/.codex`
- `--interval <ms>` Refresh interval (minimum `500`, default `1500`)
- `--once` Render once and exit
- `--no-color` Disable ANSI colors

## Local Command Install

```bash
cd codex-monitor
npm link
codex-monitor
```

## Development

```bash
npm run build
npm run typecheck
npm run monitor
```

## Notes

- If the latest rate-limit event is old, the dashboard shows a warning.
- Weekly values may lag when only stale rate-limit events are available.
