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
  const [mine] = await tx.select({ local: runsOnThisHostSql(host) }).from(agents).where(eq(agents.id, run.agentId));
  if (!mine?.local) return;
  const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(heartbeatRuns)
    .innerJoin(agents, eq(agents.id, heartbeatRuns.agentId))
    .where(and(eq(heartbeatRuns.status, "running"), runsOnThisHostSql(host),
      replacedRunIds.length ? notInArray(heartbeatRuns.id, replacedRunIds) : undefined));
  const running = Number(row?.count ?? 0);
  if (running >= limit) throw full(running, limit);
}
