// automax: one cap on agent runs that execute on THIS host at once, across every agent and company.
// Per-agent maxConcurrentRuns holds each agent, but five agents at 1-2 runs each can still start eight
// Claude Code / Codex / agy processes together next to a 33 GB local model: the 2026-12-16 OOM. Off unless
// AUTOMAX_MAX_LOCAL_RUNS is a positive integer. A run held here stays queued and is redriven by the
// queued-run sweep, exactly like a full agent slot (AUT-515 F1: an idle agent's long run no longer takes the reserve).
// Agents that run elsewhere through the automax machine shim (adapterConfig.env.AUTOMAX_MACHINE naming
// another host) and API-only adapters (http, lite_local, process, paperclip_runner) do not count.
import { agents, heartbeatRuns } from "@paperclipai/db";
import { and, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import os from "node:os";
import { readFileSync } from "node:fs";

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

// automax (AUT-1497): the five is the floor. Above it a run starts only while free memory covers its reservation plus a
// headroom, up to a ceiling. AUTOMAX_MEM_ADMISSION=0 reverts to the fixed cap. The GPU/local-model memory is already out of
// MemAvailable, so it needs no rule of its own here.
export const AUTOMAX_RESERVATION_GIB: Record<string, number> = { claude_local: 3, codex_local: 2, agy_local: 2 };
export const AUTOMAX_DEFAULT_RESERVATION_GIB = 3;

export function automaxMemAdmission(env: NodeJS.ProcessEnv = process.env): { on: boolean; ceiling: number; headroomGiB: number } {
  const num = (k: string, d: number) => { const n = Number.parseFloat(env[k] ?? ""); return Number.isFinite(n) && n >= 0 ? n : d; };
  return { on: (env.AUTOMAX_MEM_ADMISSION ?? "1") !== "0", ceiling: Math.floor(num("AUTOMAX_MAX_LOCAL_RUNS_CEILING", 10)),
    headroomGiB: num("AUTOMAX_MEM_HEADROOM_GIB", 10) };
}

export function automaxReservationGiB(adapterType: string | null | undefined, env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseFloat(env.AUTOMAX_RUN_RESERVATION_GIB ?? "");
  return Number.isFinite(n) && n > 0 ? n : (AUTOMAX_RESERVATION_GIB[adapterType ?? ""] ?? AUTOMAX_DEFAULT_RESERVATION_GIB);
}

function readMemAvailGiB(): number | null {
  try { const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync("/proc/meminfo", "utf8")); return m ? Number(m[1]) / 2 ** 20 : null; }
  catch { return null; }
}
let memReader: () => number | null = readMemAvailGiB;
/** Tests only: replace the free-memory reading. */
export function setMemAvailReader(f: (() => number | null) | null) { memReader = f ?? readMemAvailGiB; }

/** The cap for a claim now: the floor while fewer than `floor` run; above it, one more than are running while the
 * free memory covers the claimer's reservation plus headroom and the ceiling is not reached; else the running count (full). */
export function automaxEffectiveLimit(floor: number, running: number, reservationGiB: number, env: NodeJS.ProcessEnv = process.env): number {
  const m = automaxMemAdmission(env);
  if (!m.on || running < floor || m.ceiling <= floor) return floor;
  const avail = memReader();
  if (avail === null) return floor;           // unreadable memory: stay at the floor
  return running < m.ceiling && avail - m.headroomGiB >= reservationGiB ? running + 1 : Math.min(running, m.ceiling);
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

/** How many long runs may run at once. Above the floor the memory ceiling raised the limit for everyone: the reserved slot stays counted against the floor, so it does not move up with the limit (AUT-1497). */
export function automaxLongCap(floor: number, limit: number, env: NodeJS.ProcessEnv = process.env): number {
  return limit > floor ? limit : limit - automaxReservedLocalRuns(limit, env);
}

/** Throws full(running, limit) when the claiming run would execute here and the host is at its cap. The caller
 * passes its own "slots full" error so the queue treats a full host exactly like a full agent (run stays queued). */
export async function assertAutomaxHostRunSlotFree(tx: Tx, run: { agentId: string }, replacedRunIds: string[],
  full: (running: number, limit: number) => Error, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const floor = automaxMaxLocalRuns(env);
  if (!floor) return;
  const host = automaxLocalHost(env);
  const [mine] = await tx.select({ local: runsOnThisHostSql(host), role: agents.role, adapterType: agents.adapterType }).from(agents).where(eq(agents.id, run.agentId));
  if (!mine?.local) return;
  const runningHere = (extra?: SQL) => tx.select({ count: sql<number>`count(*)::int` }).from(heartbeatRuns)
    .innerJoin(agents, eq(agents.id, heartbeatRuns.agentId))
    .where(and(eq(heartbeatRuns.status, "running"), runsOnThisHostSql(host),
      replacedRunIds.length ? notInArray(heartbeatRuns.id, replacedRunIds) : undefined, extra));
  const [row] = await runningHere();
  const running = Number(row?.count ?? 0);
  const limit = automaxEffectiveLimit(floor, running, automaxReservationGiB(mine.adapterType, env), env);
  if (running >= limit) throw full(running, limit);
  // automax patch (AUT-712): a long job may not take the reserved slot, so a lead's short dispatch run always gets through.
  if (AUTOMAX_SHORT_RUN_ROLES.includes(mine.role)) return;
  const longCap = automaxLongCap(floor, limit, env);
  if (longCap >= limit) return;
  // automax (AUT-515, Muk 2026-12-28 "B"): only short lead runs take the reserved slot. An idle agent's long run waits
  // in queue order like any other long run; the AUT-742 idle exception is removed (it let four first runs fill the cap).
  const [longRow] = await runningHere(notInArray(agents.role, [...AUTOMAX_SHORT_RUN_ROLES]));
  const long = Number(longRow?.count ?? 0);
  if (long >= longCap) throw full(long, longCap);
}

/** What a round of slot offers may do now: `full` nothing starts; `leads-only` only a lead's short run does (the shared slots are taken). */
export type HostSlotState = "open" | "leads-only" | "full";

/** The host's slots as a claim would find them (AUT-1235): the same counts as {@link assertAutomaxHostRunSlotFree}, without a claiming run. */
export async function automaxHostSlotState(tx: Tx, env: NodeJS.ProcessEnv = process.env): Promise<HostSlotState> {
  const floor = automaxMaxLocalRuns(env);
  if (!floor) return "open";
  const host = automaxLocalHost(env);
  const count = async (extra?: SQL) => {
    const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(heartbeatRuns)
      .innerJoin(agents, eq(agents.id, heartbeatRuns.agentId))
      .where(and(eq(heartbeatRuns.status, "running"), runsOnThisHostSql(host), extra));
    return Number(row?.count ?? 0);
  };
  const running = await count();
  const limit = automaxEffectiveLimit(floor, running, automaxReservationGiB(null, env), env); // AUT-1497: offers use the default reservation
  if (running >= limit) return "full";
  const longCap = automaxLongCap(floor, limit, env);
  if (longCap >= limit) return "open";
  return await count(notInArray(agents.role, [...AUTOMAX_SHORT_RUN_ROLES])) >= longCap ? "leads-only" : "open";
}

/** Agents whose runs are short dispatch runs: the only ones that may take the reserved slot. */
export async function automaxLeadAgentIds(tx: Tx): Promise<Set<string>> {
  const rows: { id: string }[] = await tx.select({ id: agents.id }).from(agents).where(inArray(agents.role, [...AUTOMAX_SHORT_RUN_ROLES]));
  return new Set(rows.map(row => row.id));
}
