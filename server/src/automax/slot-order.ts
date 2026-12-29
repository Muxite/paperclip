// automax (AUT-755): which agent gets a free host slot. While AUTOMAX_MAX_LOCAL_RUNS is set, the agents are tried most
// urgent first, not in query order and not the run's own agent first. Only the order changes: every agent's pass
// claims exactly as it does upstream, so a run that cannot start (agent at its own limit, paused, task not ready)
// fails its claim and the next agent is tried. Off (cap unset) nothing here runs.
import { companies, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { issueRunPriorityRank } from "../services/heartbeat/queued-run-line.js";
import { logger } from "../middleware/logger.js";
import { isAgentDispatchActive } from "../services/agent-start-lock.js";
import { automaxHostSlotState, automaxLeadAgentIds, type HostSlotState } from "./host-run-cap.js";

export const SLOT_ORDER_HOUR_MS = 60 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One queued run, as the slot order reads it. `ready`: its task's dependencies are done (dispatch's readinessRank < 3). */
export type SlotRun = { agentId: string; ready: boolean; priorityRank: number; createdAt: Date };

/** Waiting lifts a run to `high` at most (AUT-825): a critical run is never behind one that only waited long. */
const AGED_RANK_LIMIT = issueRunPriorityRank("high");

/** Lower is more urgent: the priority rank, less one for every full hour the run has waited, down to {@link AGED_RANK_LIMIT}. */
export function slotUrgency(run: Pick<SlotRun, "priorityRank" | "createdAt">, now: Date): number {
  const waitedHours = Math.floor(Math.max(0, now.getTime() - run.createdAt.getTime()) / SLOT_ORDER_HOUR_MS);
  return Math.max(Math.min(run.priorityRank, AGED_RANK_LIMIT), run.priorityRank - waitedHours);
}

/**
 * Agents in the order a free slot is offered: by their best ready run (lowest urgency, then oldest). Agents with no ready
 * run come last, ordered by their most urgent run. Pure: the DB read is in {@link automaxSlotOrder}.
 */
export function orderAgentsForFreeSlot(runs: readonly SlotRun[], now: Date): string[] {
  const best = new Map<string, { run: SlotRun; urgency: number; ready: boolean }>();
  for (const run of runs) {
    const urgency = slotUrgency(run, now);
    const current = best.get(run.agentId);
    const better = !current
      || (run.ready && !current.ready)
      || (run.ready === current.ready && (urgency < current.urgency
        || (urgency === current.urgency && run.createdAt.getTime() < current.run.createdAt.getTime())));
    if (better) best.set(run.agentId, { run, urgency, ready: run.ready });
  }
  return [...best.entries()].sort(([leftId, left], [rightId, right]) =>
    Number(right.ready) - Number(left.ready)
    || left.urgency - right.urgency
    || left.run.createdAt.getTime() - right.run.createdAt.getTime()
    || leftId.localeCompare(rightId)).map(([agentId]) => agentId);
}

/**
 * Reads every queued run that dispatch may start (active company, past the worktree cutoff, optional company scope),
 * joins its task's priority and dependency readiness, and orders the agents. Two reads per company plus one for the
 * tasks, never one per run.
 */
export async function automaxSlotOrder(db: Db, input: {
  companyId?: string;
  cutoff: Date | null;
  now?: Date;
  listDependencyReadiness: (companyId: string, issueIds: string[]) => Promise<Map<string, { isDependencyReady: boolean }>>;
}): Promise<string[]> {
  const now = input.now ?? new Date();
  const rows = await db.select({
    agentId: heartbeatRuns.agentId,
    companyId: heartbeatRuns.companyId,
    createdAt: heartbeatRuns.createdAt,
    issueId: sql<string | null>`${heartbeatRuns.contextSnapshot}->>'issueId'`,
  }).from(heartbeatRuns)
    .innerJoin(companies, eq(companies.id, heartbeatRuns.companyId))
    .where(and(
      eq(heartbeatRuns.status, "queued"),
      eq(companies.status, "active"),
      input.companyId ? eq(heartbeatRuns.companyId, input.companyId) : undefined,
      input.cutoff ? gte(heartbeatRuns.createdAt, input.cutoff) : undefined,
    ));
  const issueIds = [...new Set(rows.flatMap(row => row.issueId && UUID.test(row.issueId) ? [row.issueId] : []))];
  const issueRows = issueIds.length
    ? await db.select({ id: issues.id, companyId: issues.companyId, priority: issues.priority })
      .from(issues).where(inArray(issues.id, issueIds))
    : [];
  const issueById = new Map(issueRows.map(row => [row.id, row]));
  // A run's task is read only within its own company, as dispatch reads it; readiness is asked for every task the
  // queued runs name, as dispatch asks.
  const issueOf = (row: { issueId: string | null; companyId: string }) => {
    const issue = row.issueId ? issueById.get(row.issueId) : undefined;
    return issue && issue.companyId === row.companyId ? issue : undefined;
  };
  const byCompany = new Map<string, string[]>();
  for (const row of rows) {
    if (row.issueId && UUID.test(row.issueId)) byCompany.set(row.companyId, [...(byCompany.get(row.companyId) ?? []), row.issueId]);
  }
  const readiness = new Map<string, { isDependencyReady: boolean }>();
  await Promise.all([...byCompany].map(async ([companyId, ids]) => {
    for (const [id, state] of await input.listDependencyReadiness(companyId, [...new Set(ids)])) readiness.set(id, state);
  }));
  const runs: SlotRun[] = rows.map(row => ({
    agentId: row.agentId,
    // Same readiness as dispatch: no task, or a task whose dependencies are done.
    ready: row.issueId ? (readiness.get(row.issueId)?.isDependencyReady ?? true) : true,
    priorityRank: issueRunPriorityRank(issueOf(row)?.priority),
    createdAt: row.createdAt,
  }));
  return orderAgentsForFreeSlot(runs, now);
}

/** One pass over the agents. `superseded()`: a newer round over every agent has begun since. */
export type SlotRound = { superseded: () => boolean };
let newestFullRound = 0;

/**
 * Begins a round of offers; call it before the order is read. A round that began while the slots were full goes on down
 * its list, so a slot that comes free halfway would go to an agent far down (AUT-825: high AUT-868 before critical
 * AUT-928). The end of that run begins a newer round from the top with a fresh order, so the older one stops there.
 * Only a round over every agent takes over: one company's drain would leave the other companies' agents out.
 */
export function beginSlotRound(input: { everyAgent: boolean }): SlotRound {
  const mine = input.everyAgent ? ++newestFullRound : newestFullRound;
  return { superseded: () => newestFullRound !== mine };
}

/**
 * Offers a free slot to `order`, in that order. An idle agent's pass is awaited, so its claim lands before the next
 * agent's. A busy agent (a pass already running for it, the caller's own included) is never awaited: the call becomes a
 * follow-up that its pass runs when it ends. Awaiting a busy pass could wait on the pass that started this offer (a run
 * that ends inside another agent's claim), so the offer does not. For that reason `ownAgentId`'s result is the
 * `emptyValue` when its pass is busy. Another agent's failed pass is logged and the offer goes on; the own agent's error
 * is rethrown after the others have been tried. A superseded round stops, except for the agents in `always`.
 * `hostSlots` (AUT-1235): read before each agent. `full`: the round stops, since a run that ended 0.1 s ago has already
 * been given its slot by the newer round from the top, and going on down the old list would hand a later slot to an agent
 * far down. `leads-only`: only `leadAgentIds` are offered. The agents in `always` still get their pass.
 */
export async function offerSlotInOrder<T>(order: readonly string[], input: {
  ownAgentId?: string;
  round?: SlotRound;
  always?: readonly string[];
  hostSlots?: () => Promise<HostSlotState>;
  leadAgentIds?: ReadonlySet<string>;
  dispatch: (agentId: string) => Promise<T>;
  emptyValue: T;
}): Promise<T> {
  let own: T = input.emptyValue;
  let ownError: { err: unknown } | null = null;
  let hostFull = false;
  for (const agentId of order) {
    const always = input.always?.includes(agentId) ?? false;
    if (input.round?.superseded() && !always) continue;
    if (hostFull && !always) continue;
    if (input.hostSlots && !always) {
      const slots = await input.hostSlots().catch((err: unknown) => {
        logger.warn({ err }, "automax slot offer: the host's slots could not be read; the offer goes on");
        return "open" as HostSlotState;
      });
      if (slots === "full") { hostFull = true; continue; }
      if (slots === "leads-only" && !input.leadAgentIds?.has(agentId)) continue;
    }
    if (isAgentDispatchActive(agentId)) {
      void input.dispatch(agentId).catch(err => logger.warn({ err, agentId },
        "automax slot offer: a busy agent's queued-run pass failed; its next pass offers again"));
      continue;
    }
    try {
      const value = await input.dispatch(agentId);
      if (agentId === input.ownAgentId) own = value;
    } catch (err) {
      if (agentId === input.ownAgentId) ownError ??= { err };
      else logger.warn({ err, agentId }, "automax slot offer: an agent's queued-run pass failed; the offer went on");
    }
  }
  if (ownError) throw ownError.err;
  return own;
}

/**
 * The offer a run's end (or any start) makes under the cap: the agents in urgency order, this run's own agent included
 * even when it has nothing queued (its pass still settles a non-invokable agent), then {@link offerSlotInOrder}.
 */
export async function offerFreeSlotInUrgencyOrder<T>(db: Db, input: {
  ownAgentId: string;
  companyId?: string;
  cutoff: Date | null;
  listDependencyReadiness: (companyId: string, issueIds: string[]) => Promise<Map<string, { isDependencyReady: boolean }>>;
  dispatch: (agentId: string) => Promise<T>;
  emptyValue: T;
}): Promise<T> {
  const round = beginSlotRound({ everyAgent: !input.companyId });
  // A failed read must not leave the slot unoffered: the own agent still gets its pass, as upstream.
  const ordered = await automaxSlotOrder(db, input).catch((err: unknown) => {
    logger.warn({ err, ownAgentId: input.ownAgentId }, "automax slot order read failed; the own agent's pass alone runs");
    return [] as string[];
  });
  // Not in the read order: no newer round would reach the own agent either, so its pass runs even when superseded.
  const listed = ordered.includes(input.ownAgentId);
  const leadAgentIds = await automaxLeadAgentIds(db).catch(() => new Set<string>());
  return offerSlotInOrder(listed ? ordered : [...ordered, input.ownAgentId], { ownAgentId: input.ownAgentId, round,
    hostSlots: () => automaxHostSlotState(db), leadAgentIds, always: listed ? [] : [input.ownAgentId], dispatch: input.dispatch, emptyValue: input.emptyValue });
}
