import { and, asc, eq, gt, inArray, isNull, lte, notLike, or, sql } from "drizzle-orm";
import { agentWakeupRequests, issueComments, issues, type Db } from "@paperclipai/db";
import { queuedCommentIdsFromWakePayload } from "../lib/queued-comment-context.js";

/**
 * automax: every deferred wake reaches a terminal state (stuck-task invariant W1).
 *
 * A `deferred_issue_execution` wake waits for a hold to lift and is then
 * promoted through normal admission. When its task ends first (done or
 * cancelled) the promotion paths refuse it, but some of them never settle the
 * row: the periodic worker re-offers it forever and admission writes an
 * `issue_state_guard_mismatch` receipt each time (2026-12-20: 212 receipts for
 * one comment on a cancelled task).
 *
 * This backstop settles a deferred wake once its task has been terminal for
 * longer than a grace period, which gives the normal release drain (and the
 * comment-reopens-a-done-task rule) every chance to act first:
 * - no person message posted after the task closed: `cancelled`, the saved work
 *   was superseded by the close;
 * - a person message posted after the close that nothing delivered:
 *   dead-lettered (`failed`, error `dead_letter: ...`). It is never dropped
 *   silently: the automax stuck-task sweeper escalates dead letters once.
 * Chat-inbound receipts are left to their own decline/retry machinery
 * (durable-chat-wakeup), which already caps attempts.
 */

export const DEAD_LETTER_PREFIX = "dead_letter:";
export const TERMINAL_TASK_SETTLED_REASON =
  "Settled: the task ended before this saved work could run, and nothing posted after the close was owed";
export const DEFAULT_TERMINAL_GRACE_MS = 30 * 60_000;

type Settlement = { wakeId: string; issueId: string; outcome: "cancelled" | "dead_letter"; reason: string };

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Comment ids a deferred wake carries: the coalesced queue plus its single source comment. */
export function deferredWakeCommentIds(payload: unknown): string[] {
  const ids = new Set(queuedCommentIdsFromWakePayload(payload));
  const single = readString((payload as Record<string, unknown> | null | undefined)?.commentId);
  if (single) ids.add(single);
  return [...ids];
}

/**
 * Settle one deferred wake with a compare-and-set on the deferred status.
 * Returns false when another writer already moved it.
 */
export async function settleDeferredWake(db: Pick<Db, "update">, input: {
  companyId: string; wakeId: string; outcome: "cancelled" | "dead_letter"; reason: string; now: Date;
}): Promise<boolean> {
  const rows = await db.update(agentWakeupRequests).set({
    status: input.outcome === "cancelled" ? "cancelled" : "failed",
    error: input.outcome === "cancelled" ? input.reason : `${DEAD_LETTER_PREFIX} ${input.reason}`,
    finishedAt: input.now,
    updatedAt: input.now,
  }).where(and(
    eq(agentWakeupRequests.companyId, input.companyId),
    eq(agentWakeupRequests.id, input.wakeId),
    eq(agentWakeupRequests.status, "deferred_issue_execution"),
  )).returning({ id: agentWakeupRequests.id });
  return rows.length > 0;
}

/**
 * Settle deferred wakes whose task has been done or cancelled for longer than
 * `graceMs`. Scoped like the receipt worker: a company, one request, or all.
 */
export async function settleUnresumableDeferredWakes(db: Db, input: {
  companyId?: string; requestId?: string; now?: Date; graceMs?: number; limit?: number;
} = {}): Promise<Settlement[]> {
  const now = input.now ?? new Date();
  const graceMs = input.graceMs ?? DEFAULT_TERMINAL_GRACE_MS;
  const cutoff = new Date(now.getTime() - graceMs);
  const candidates = await db.select({
    id: agentWakeupRequests.id, companyId: agentWakeupRequests.companyId, payload: agentWakeupRequests.payload,
    issueId: issues.id, status: issues.status, completedAt: issues.completedAt, cancelledAt: issues.cancelledAt,
    updatedAt: issues.updatedAt,
  }).from(agentWakeupRequests).innerJoin(issues, and(
    eq(issues.companyId, agentWakeupRequests.companyId),
    sql`${issues.id}::text = ${agentWakeupRequests.payload}->>'issueId'`,
  )).where(and(
    input.companyId ? eq(agentWakeupRequests.companyId, input.companyId) : undefined,
    input.requestId ? eq(agentWakeupRequests.id, input.requestId) : undefined,
    eq(agentWakeupRequests.status, "deferred_issue_execution"),
    inArray(issues.status, ["done", "cancelled"]),
    or(isNull(agentWakeupRequests.idempotencyKey), notLike(agentWakeupRequests.idempotencyKey, "chat-inbound:%")),
    lte(agentWakeupRequests.requestedAt, cutoff),
  )).orderBy(asc(agentWakeupRequests.requestedAt)).limit(input.limit ?? 100);

  const settled: Settlement[] = [];
  for (const wake of candidates) {
    // When the task closed. Older rows may lack the stamp; the last update is the closest fact we have.
    const closedAt = (wake.status === "cancelled" ? wake.cancelledAt : wake.completedAt) ?? wake.updatedAt;
    if (closedAt > cutoff) continue; // closed too recently: the normal paths still get their turn
    const commentIds = deferredWakeCommentIds(wake.payload);
    const lateHuman = commentIds.length === 0 ? [] : await db.select({ id: issueComments.id })
      .from(issueComments).where(and(
        eq(issueComments.companyId, wake.companyId), eq(issueComments.issueId, wake.issueId),
        inArray(issueComments.id, commentIds), eq(issueComments.authorType, "user"),
        isNull(issueComments.createdByRunId), isNull(issueComments.deletedAt),
        gt(issueComments.createdAt, closedAt),
      ));
    const outcome = lateHuman.length > 0 ? "dead_letter" as const : "cancelled" as const;
    const reason = outcome === "cancelled" ? TERMINAL_TASK_SETTLED_REASON
      : `task ${wake.status} at ${closedAt.toISOString()}; ${lateHuman.length} person message(s) posted after the close `
        + `were never delivered (${lateHuman.map(row => row.id).join(",")}); escalate, do not drop`;
    if (await settleDeferredWake(db, { companyId: wake.companyId, wakeId: wake.id, outcome, reason, now })) {
      settled.push({ wakeId: wake.id, issueId: wake.issueId, outcome, reason });
    }
  }
  return settled;
}
