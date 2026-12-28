// automax: one cap on agent runs that execute on THIS host at once, across every agent and company.
// Per-agent maxConcurrentRuns holds each agent, but five agents at 1-2 runs each can still start eight
// Claude Code / Codex / agy processes together next to a 33 GB local model: the 2026-12-16 OOM. Off unless
// AUTOMAX_MAX_LOCAL_RUNS is a positive integer. A run held here stays queued and is redriven by the
// queued-run sweep (or by the next run that finishes for its own agent), exactly like a full agent slot.
// Agents that run elsewhere through the automax machine shim (adapterConfig.env.AUTOMAX_MACHINE naming
// another host) and API-only adapters (http, lite_local, process, paperclip_runner) do not count.
import { agents, heartbeatRuns } from "@paperclipai/db";
import { and, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import os from "node:os";

export const AUTOMAX_LOCAL_PROCESS_ADAPTERS = [
  "claude_local", "codex_local", "agy_local", "gemini_local", "cursor_local", "opencode_local", "pi_local",
  "kimi_local", "grok_local",
] as const;

export function automaxMaxLocalRuns(env: NodeJS.ProcessEnv = process.env): number | null {
  const n = Number.parseInt(env.AUTOMAX_MAX_LOCAL_RUNS ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Roles whose runs are short dispatch runs: a lead's run moves a task on and never builds. Only they may take the reserved slot. */
export const AUTOMAX_SHORT_RUN_ROLES: readonly string[] = ["pm"]; // automax patch (AUT-712)

/** Host slots that only short runs may take (AUTOMAX_RESERVED_LOCAL_RUNS, default 1), never more than limit-1: a long job cannot hold the last slot. */
export function automaxReservedLocalRuns(limit: number, env: NodeJS.ProcessEnv = process.env): number { // automax patch (AUT-712)
  const n = Number.parseInt(env.AUTOMAX_RESERVED_LOCAL_RUNS ?? "", 10);
  const want = Number.isFinite(n) && n >= 0 ? n : 1;
  return Math.min(want, Math.max(0, limit - 1));
}

export function automaxLocalHost(env: NodeJS.ProcessEnv = process.env): string {
  return (env.AUTOMAX_HOST || os.hostname()).split(".")[0].toLowerCase();
}

/** SQL: this agent's runs execute on this host (a local process adapter, not shimmed to another machine). */
export function runsOnThisHostSql(host: string): SQL<boolean> {
  const machine = sql`lower(coalesce(${agents.adapterConfig}->'env'->'AUTOMAX_MACHINE'->>'value', ${agents.adapterConfig}->'env'->>'AUTOMAX_MACHINE', ''))`;
  return sql<boolean>`(${inArray(agents.adapterType, [...AUTOMAX_LOCAL_PROCESS_ADAPTERS])} and (${machine} = '' or ${machine} = ${host}))`;
}

type Tx = { select: (...args: any[]) => any };

/** Throws full(running, limit) when the claiming run would execute here and the host is at its cap. The caller
 * passes its own "slots full" error so the queue treats a full host exactly like a full agent (run stays queued). */
export async function assertAutomaxHostRunSlotFree(tx: Tx, run: { agentId: string }, replacedRunIds: string[],
  full: (running: number, limit: number) => Error, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const limit = automaxMaxLocalRuns(env);
  if (!limit) return;
  const host = automaxLocalHost(env);
  const [mine] = await tx.select({ local: runsOnThisHostSql(host), role: agents.role }).from(agents).where(eq(agents.id, run.agentId));
  if (!mine?.local) return;
  const runningHere = (extra?: SQL) => tx.select({ count: sql<number>`count(*)::int` }).from(heartbeatRuns)
    .innerJoin(agents, eq(agents.id, heartbeatRuns.agentId))
    .where(and(eq(heartbeatRuns.status, "running"), runsOnThisHostSql(host),
      replacedRunIds.length ? notInArray(heartbeatRuns.id, replacedRunIds) : undefined, extra));
  const [row] = await runningHere();
  const running = Number(row?.count ?? 0);
  if (running >= limit) throw full(running, limit);
  // automax patch (AUT-712): a long job may not take the reserved slot, so a lead's short dispatch run always gets through.
  if (AUTOMAX_SHORT_RUN_ROLES.includes(mine.role)) return;
  const reserved = automaxReservedLocalRuns(limit, env);
  if (reserved === 0) return;
  // automax patch (AUT-742): an agent with nothing running here may take the reserved slot too, so one idle agent
  // is not stuck behind other agents' long jobs.
  const [ownRow] = await runningHere(eq(heartbeatRuns.agentId, run.agentId));
  if (Number(ownRow?.count ?? 0) === 0) return;
  const [longRow] = await runningHere(notInArray(agents.role, [...AUTOMAX_SHORT_RUN_ROLES]));
  const long = Number(longRow?.count ?? 0);
  if (long >= limit - reserved) throw full(long, limit - reserved);
}
