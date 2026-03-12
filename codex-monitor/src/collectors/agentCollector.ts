import { existsSync } from "node:fs";
import type { AgentSnapshot, ProcessSnapshot, RunningTask } from "../types.js";
import { extractTaskHintsFromLogLines } from "../parsers/logParser.js";
import { runCommandOrNull } from "../utils/command.js";
import { epochSecondsNow, secondsSince } from "../utils/timeWindow.js";
import { querySqliteJson } from "./sqlite.js";

interface ThreadRow {
  id: string;
  updated_at: number;
  tokens_used: number;
  agent_nickname: string;
  agent_role: string;
  title: string;
  parent_thread_id: string;
}

interface JobRow {
  kind: string;
  job_key: string;
  status: string;
  started_at: number | null;
}

interface AgentJobRow {
  id: string;
  name: string;
  status: string;
  updated_at: number;
}

interface AgentJobItemRow {
  job_id: string;
  item_id: string;
  status: string;
  updated_at: number;
  assigned_thread_id: string;
}

const THREAD_SQL = `
  SELECT
    id,
    updated_at,
    tokens_used,
    COALESCE(agent_nickname, '') AS agent_nickname,
    COALESCE(agent_role, '') AS agent_role,
    COALESCE(title, '') AS title,
    CASE
      WHEN json_valid(source) THEN COALESCE(json_extract(source, '$.subagent.thread_spawn.parent_thread_id'), '')
      ELSE ''
    END AS parent_thread_id
  FROM threads
  WHERE archived = 0
  ORDER BY updated_at DESC
  LIMIT 250;
`;

const JOB_SQL = `
  SELECT kind, job_key, status, started_at
  FROM jobs
  WHERE status NOT IN ('completed', 'done', 'success', 'failed', 'cancelled')
  LIMIT 100;
`;

const AGENT_JOB_SQL = `
  SELECT id, name, status, updated_at
  FROM agent_jobs
  WHERE status NOT IN ('completed', 'done', 'success', 'failed', 'cancelled')
  LIMIT 100;
`;

const AGENT_JOB_ITEM_SQL = `
  SELECT job_id, item_id, status, updated_at, COALESCE(assigned_thread_id, '') AS assigned_thread_id
  FROM agent_job_items
  WHERE status NOT IN ('completed', 'done', 'success', 'failed', 'cancelled')
  LIMIT 100;
`;

function threadStatus(row: ThreadRow, nowEpochSeconds: number): string {
  const age = secondsSince(row.updated_at, nowEpochSeconds);

  if (row.agent_role === "explorer") {
    return age <= 180 ? "scanning" : "active";
  }

  if (row.agent_role === "worker") {
    return age <= 180 ? "running" : "active";
  }

  return age <= 120 ? "running" : "active";
}

function normalizeStatus(value: string): string {
  if (value === "in_progress") return "running";
  if (value === "queued") return "queued";
  if (value === "retrying") return "retrying";
  return value;
}

export function collectAgentSnapshot(
  stateDbPath: string,
  tuiLogPath: string,
  processSnapshot: ProcessSnapshot,
  nowEpochSeconds = epochSecondsNow()
): AgentSnapshot {
  const threads = querySqliteJson<ThreadRow>(stateDbPath, THREAD_SQL, 3500);
  const jobs = querySqliteJson<JobRow>(stateDbPath, JOB_SQL, 2000);
  const agentJobs = querySqliteJson<AgentJobRow>(stateDbPath, AGENT_JOB_SQL, 2000);
  const agentJobItems = querySqliteJson<AgentJobItemRow>(stateDbPath, AGENT_JOB_ITEM_SQL, 2000);

  const activeThreadThresholdSeconds = 10 * 60;
  const activeThreads = threads.filter((row) => secondsSince(row.updated_at, nowEpochSeconds) <= activeThreadThresholdSeconds);

  const activeSubagents = activeThreads.filter((row) => row.parent_thread_id.length > 0 || row.agent_role.length > 0);
  const activeTopLevelAgents = activeThreads.filter((row) => row.parent_thread_id.length === 0 && row.agent_role.length === 0);

  const tasks: RunningTask[] = [];

  for (const thread of activeTopLevelAgents) {
    tasks.push({
      id: thread.id,
      name: `agent-${thread.id.slice(0, 8)}`,
      type: "agent",
      status: threadStatus(thread, nowEpochSeconds),
      updatedAt: thread.updated_at,
      detail: `${thread.tokens_used} tokens`
    });
  }

  for (const thread of activeSubagents) {
    const nickname = thread.agent_nickname || thread.agent_role || `subagent-${thread.id.slice(0, 8)}`;
    tasks.push({
      id: thread.id,
      name: nickname,
      type: "subagent",
      status: threadStatus(thread, nowEpochSeconds),
      updatedAt: thread.updated_at,
      detail: thread.parent_thread_id ? `parent ${thread.parent_thread_id.slice(0, 8)}` : undefined
    });
  }

  for (const job of jobs) {
    tasks.push({
      id: `${job.kind}:${job.job_key}`,
      name: `${job.kind}:${job.job_key}`,
      type: "job",
      status: normalizeStatus(job.status),
      updatedAt: job.started_at ?? nowEpochSeconds,
      detail: "jobs table"
    });
  }

  for (const job of agentJobs) {
    tasks.push({
      id: job.id,
      name: job.name || job.id,
      type: "job",
      status: normalizeStatus(job.status),
      updatedAt: job.updated_at,
      detail: "agent_jobs"
    });
  }

  for (const item of agentJobItems) {
    tasks.push({
      id: `${item.job_id}:${item.item_id}`,
      name: `${item.job_id.slice(0, 8)}:${item.item_id}`,
      type: "job",
      status: normalizeStatus(item.status),
      updatedAt: item.updated_at,
      detail: item.assigned_thread_id ? `thread ${item.assigned_thread_id.slice(0, 8)}` : "agent_job_items"
    });
  }

  if (existsSync(tuiLogPath)) {
    const tailResult = runCommandOrNull("tail", ["-n", "120", tuiLogPath], 1500);
    if (tailResult && tailResult.code === 0) {
      const hints = extractTaskHintsFromLogLines(
        tailResult.stdout.split("\n").filter((line) => line.trim().length > 0),
        nowEpochSeconds
      );
      tasks.push(...hints);
    }
  }

  const processBasedAgents = processSnapshot.processes.filter((processInfo) => processInfo.role !== "codex_app_server").length;

  const uniqueTasks = new Map<string, RunningTask>();
  for (const task of tasks) {
    if (!uniqueTasks.has(task.id)) {
      uniqueTasks.set(task.id, task);
    }
  }

  const runningTasks = [...uniqueTasks.values()]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20);

  const activeAgents = Math.max(activeTopLevelAgents.length, processBasedAgents);

  return {
    activeAgents,
    activeSubagents: activeSubagents.length,
    runningTasks,
    activeJobCount: jobs.length + agentJobs.length + agentJobItems.length
  };
}
