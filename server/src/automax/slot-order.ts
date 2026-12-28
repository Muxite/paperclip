// automax (AUT-755): which agent gets a free host slot. While AUTOMAX_MAX_LOCAL_RUNS is set, the agents are tried most
// urgent first, not in query order and not the run's own agent first. Only the order changes: every agent's pass
// claims exactly as it does upstream, so a run that cannot start (agent at its own limit, paused, task not ready)
// fails its claim and the next agent is tried. Off (cap unset) nothing here runs.
import { companies, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { issueRunPriorityRank } from "../services/heartbeat/queued-run-line.js";
import { logger } from "../middleware/logger.js";
import { isAgentDispatchActive } from "../services/agent-start-lock.js";

export const SLOT_ORDER_HOUR_MS = 60 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One queued run, as the slot order reads it. `ready`: its task's dependencies are done (dispatch's readinessRank < 3). */
export type SlotRun = { agentId: string; ready: boolean; priorityRank: number; createdAt: Date };

/** Lower is more urgent: the priority rank, less one for every full hour the run has waited (so a low run ages to the top). */
export function slotUrgency(run: Pick<SlotRun, "priorityRank" | "createdAt">, now: Date): number {
  const waitedHours = Math.floor(Math.max(0, now.getTime() - run.createdAt.getTime()) / SLOT_ORDER_HOUR_MS);
  return run.priorityRank - waitedHours;
}

/**
 * Agents in the order a free slot is offered: by their best ready run (lowest urgency, then oldest), agents with no
 * ready run last (oldest queued run first). Pure: the DB read is in {@link automaxSlotOrder}.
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
  const byCompany = new Map<string, string[]>();
  for (const row of rows) {
    const issue = row.issueId ? issueById.get(row.issueId) : undefined;
    if (issue) byCompany.set(row.companyId, [...(byCompany.get(row.companyId) ?? []), issue.id]);
  }
  const readiness = new Map<string, { isDependencyReady: boolean }>();
  await Promise.all([...byCompany].map(async ([companyId, ids]) => {
    for (const [id, state] of await input.listDependencyReadiness(companyId, [...new Set(ids)])) readiness.set(id, state);
  }));
  const runs: SlotRun[] = rows.map(row => {
    const issue = row.issueId ? issueById.get(row.issueId) : undefined;
    return {
      agentId: row.agentId,
      // Same readiness as dispatch: no task, or a task whose dependencies are done.
      ready: row.issueId ? (issue ? (readiness.get(issue.id)?.isDependencyReady ?? true) : true) : true,
      priorityRank: issueRunPriorityRank(issue?.priority),
      createdAt: row.createdAt,
    };
  });
  return orderAgentsForFreeSlot(runs, now);
}

/**
 * Offers a free slot to `order`, in that order. An idle agent's pass is awaited, so its claim lands before the next
 * agent's. A busy agent (a pass already running for it) is not awaited: its pass takes a follow-up and offers again when
 * it ends. So no awaited pass can wait on the pass that started it. `ownAgentId` is always awaited and its result is
 * what this returns; another agent's failed pass is logged and the offer goes on. Its own error is rethrown after the
 * others have been tried.
 */
export async function offerSlotInOrder<T>(order: readonly string[], input: {
  ownAgentId?: string;
  dispatch: (agentId: string) => Promise<T>;
  emptyValue: T;
}): Promise<T> {
  let own: T = input.emptyValue;
  let ownError: { err: unknown } | null = null;
  for (const agentId of order) {
    if (agentId !== input.ownAgentId && isAgentDispatchActive(agentId)) {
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
  const ordered = await automaxSlotOrder(db, input);
  const order = ordered.includes(input.ownAgentId) ? ordered : [...ordered, input.ownAgentId];
  return offerSlotInOrder(order, { ownAgentId: input.ownAgentId, dispatch: input.dispatch, emptyValue: input.emptyValue });
}
