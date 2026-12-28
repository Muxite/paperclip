// automax (AUT-770): a person releases a Muse hold left by unfinished operations; closing a task never cancels an open Muse run.
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { heartbeatRuns, issues, museRunnerAssignments } from "@paperclipai/db";
import { conflict, forbidden, HttpError } from "../errors.js";
import { logActivity, publishActivity, type ActivityPublication } from "../services/activity-log.js";
import { logger } from "../middleware/logger.js";

export type OperatorActorLike = { type?: string | null; source?: string | null } | null | undefined;

/** Only a person signed in through the browser may release a hold. Board API keys and local scripts act as the owner, so they never pass. */
export function assertSignedInBrowserOperator(actor: OperatorActorLike): void {
  if (actor?.type !== "board" || actor.source !== "session") {
    throw forbidden("Releasing unfinished Muse work needs a person signed in through the browser. API keys, local scripts and agents cannot release it.");
  }
}

const READ_TOOL = /^(read|list|get|search|fetch|find|view|check)[_-]/;

/** What a person sees for an unfinished operation: its name and whether it only reads. */
export function describeUnfinishedOperation(command: unknown): { name: string; kind: "read" | "write" | "unknown" } {
  const c = (command && typeof command === "object" ? command : {}) as { action?: unknown; input?: unknown };
  const action = typeof c.action === "string" ? c.action : "unknown";
  if (action !== "tool") return { name: action, kind: "write" };
  const input = (c.input && typeof c.input === "object" ? c.input : {}) as Record<string, unknown>;
  const raw = [input.tool, input.name, input.toolName].find(v => typeof v === "string") as string | undefined;
  if (!raw) return { name: "tool", kind: "unknown" };
  return { name: raw, kind: READ_TOOL.test(raw) ? "read" : "write" };
}

/** The confirmed list must be exactly the current unfinished set: a new operation after the person read the list is not confirmed. */
export function sameOperationSet(confirmed: readonly string[], current: readonly string[]): boolean {
  const a = [...new Set(confirmed)].sort();
  const b = [...new Set(current)].sort();
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * AUT-515 F2 (owner answer B on AUT-824): a worker's own close during its run is recorded on that run and applied when
 * the run ends normally. A drop is written to the activity feed, never silent.
 */
/**
 * Only the assignee agent, acting from its open run, may have its close deferred. Anyone else is refused.
 * The agent id is the authenticated identity; the run id alone can come from an unverified header (AUT-515 review).
 */
export function isOwnRunCloseDeferrable(
  actor: { type?: string | null; agentId?: string | null; runId?: string | null } | null | undefined,
  open: { runId: string } | null,
  assigneeAgentId: string | null,
): boolean {
  return actor?.type === "agent" && !!assigneeAgentId && actor.agentId === assigneeAgentId
    && !!open && !!actor.runId && actor.runId === open.runId;
}

export type DeferredMuseClose = {
  issueId: string;
  status: string;
  /** The task as the worker left it. If either changed before the run ends, the deferred close is dropped. */
  expectedStatus: string;
  expectedAssigneeAgentId: string | null;
  requestedAt: string;
};

export function deferredMuseCloseOf(contextSnapshot: unknown): DeferredMuseClose | null {
  const d = contextSnapshot && typeof contextSnapshot === "object"
    ? (contextSnapshot as { museDeferredClose?: unknown }).museDeferredClose : undefined;
  if (!d || typeof d !== "object") return null;
  const c = d as Partial<DeferredMuseClose>;
  return typeof c.issueId === "string" && typeof c.status === "string" && typeof c.expectedStatus === "string"
    && (typeof c.expectedAssigneeAgentId === "string" || c.expectedAssigneeAgentId === null)
    ? c as DeferredMuseClose : null;
}

/** Applies a deferred close only when the run ended normally and the task is still the one the worker closed. */
export function shouldApplyDeferredMuseClose(
  run: { status: string; contextSnapshot: unknown },
  issue: { status: string; assigneeAgentId: string | null } | null,
): boolean {
  const d = deferredMuseCloseOf(run.contextSnapshot);
  if (!d || run.status !== "succeeded" || !issue) return false;
  return issue.status === d.expectedStatus && issue.assigneeAgentId === d.expectedAssigneeAgentId;
}

/**
 * Records the close on the run, atomically, and only while the run is still running. Returns false when the run has
 * already ended, so the caller refuses instead of returning 202 for a close that no run end would apply (AUT-515 review).
 */
export async function deferMuseClose(db: Db, runId: string, close: DeferredMuseClose): Promise<boolean> {
  const updated = await db.update(heartbeatRuns)
    .set({ contextSnapshot: sql`jsonb_set(coalesce(${heartbeatRuns.contextSnapshot}, '{}'::jsonb), '{museDeferredClose}', ${JSON.stringify(close)}::jsonb)` })
    .where(and(eq(heartbeatRuns.id, runId), eq(heartbeatRuns.status, "running"),
      sql`coalesce(jsonb_typeof(${heartbeatRuns.contextSnapshot}), 'object') = 'object'`))
    .returning({ id: heartbeatRuns.id });
  return updated.length > 0;
}

/**
 * Applies a deferred close once its run has ended, if the task is still as the worker left it, and always clears the
 * deferral (atomically). Safe to call from every terminal path and from the periodic sweep: a second call finds nothing.
 */
export async function applyDeferredMuseClose(db: Db, run: { id: string; status: string; contextSnapshot: unknown }): Promise<boolean> {
  const d = deferredMuseCloseOf(run.contextSnapshot);
  if (!d) {
    // A malformed deferral is removed, not re-selected by every sweep.
    if (hasDeferralKey(run.contextSnapshot)) await clearDeferredMuseClose(db, run.id);
    return false;
  }
  const [issue] = await db.select({ companyId: issues.companyId, status: issues.status, assigneeAgentId: issues.assigneeAgentId })
    .from(issues).where(eq(issues.id, d.issueId));
  const shouldApply = shouldApplyDeferredMuseClose(run, issue ?? null);
  const now = new Date();
  const publications: ActivityPublication[] = [];
  const applied = await db.transaction(async tx => {
    // The close is conditional on the state the worker left: a concurrent change to the task makes it a no-op.
    const rows = shouldApply ? await tx.update(issues).set({
      status: d.status,
      updatedAt: now,
      checkoutRunId: null,
      executionRunId: null,
      executionAgentNameKey: null,
      executionLockedAt: null,
      ...(d.status === "done" ? { completedAt: now } : {}),
      ...(d.status === "cancelled" ? { cancelledAt: now } : {}),
    }).where(and(
      eq(issues.id, d.issueId),
      eq(issues.status, d.expectedStatus),
      d.expectedAssigneeAgentId === null ? isNull(issues.assigneeAgentId) : eq(issues.assigneeAgentId, d.expectedAssigneeAgentId),
    )).returning({ id: issues.id }) : [];
    const didApply = rows.length > 0;
    await clearDeferredMuseClose(tx as unknown as Db, run.id);
    // A drop is written to the feed too, so a worker's accepted close never disappears without a trace.
    if (issue) {
      await logActivity(tx as unknown as Db, {
        companyId: issue.companyId, actorType: "system", actorId: "muse-deferred-close", action: "issue.updated",
        entityType: "issue", entityId: d.issueId, issueId: d.issueId, runId: run.id,
        details: didApply
          ? { status: d.status, reason: "muse_close_deferred_applied", requestedAt: d.requestedAt }
          : { status: issue.status, reason: "muse_close_deferred_dropped", requested: d.status, requestedAt: d.requestedAt,
              runStatus: run.status, why: run.status !== "succeeded" ? "run_did_not_succeed" : "task_changed" },
      }, publications);
    }
    return didApply;
  });
  for (const publication of publications) publishActivity(publication);
  return applied;
}

function hasDeferralKey(contextSnapshot: unknown): boolean {
  return !!contextSnapshot && typeof contextSnapshot === "object" && "museDeferredClose" in contextSnapshot;
}

async function clearDeferredMuseClose(db: Db, runId: string): Promise<void> {
  await db.update(heartbeatRuns)
    .set({ contextSnapshot: sql`${heartbeatRuns.contextSnapshot} - 'museDeferredClose'` })
    .where(eq(heartbeatRuns.id, runId));
}

/** Catch-all for runs that end through a writer that does not call the lifecycle hook (AUT-515 review). */
export async function applyDeferredMuseClosesOnce(db: Db, limit = 50): Promise<number> {
  const terminal = ["succeeded", "failed", "cancelled", "timed_out", "interrupted"];
  const runs = await db.select({ id: heartbeatRuns.id, status: heartbeatRuns.status, contextSnapshot: heartbeatRuns.contextSnapshot })
    .from(heartbeatRuns)
    .where(and(inArray(heartbeatRuns.status, terminal),
      sql`${heartbeatRuns.contextSnapshot} -> 'museDeferredClose' is not null`))
    .limit(limit);
  let applied = 0;
  for (const run of runs) {
    // One bad row must not stop the others; it is retried on the next sweep.
    try {
      if (await applyDeferredMuseClose(db, run)) applied += 1;
    } catch (err) {
      logger.warn({ err, runId: run.id }, "deferred Muse task close could not be applied; retried on the next sweep");
    }
  }
  return applied;
}

/** A close (done or cancelled) would cancel an open Muse run and fence the worker. Refuse it and name the run. */
export function museCloseRefusal(status: string, open: { runId: string } | null): HttpError | null {
  if (!open || (status !== "done" && status !== "cancelled")) return null;
  return conflict(
    `Muse run ${open.runId} is still open on this task. Wait for the run to end, then close the task. Closing now cancels the run and locks Muse out of all new work.`,
    { code: "muse_run_open", runId: open.runId },
  );
}

/**
 * The open Muse run for an agent, if any: a running muse_external run or a live Muse assignment. With `issueId`, only
 * a run on that task counts (AUT-770: closing task T1 must not refuse because an unrelated task T2 has a Muse run).
 * A run whose task id is unknown counts, so the guard fails closed.
 */
export async function openMuseRunForAgent(db: Db, companyId: string, agentId: string, issueId?: string): Promise<{ runId: string } | null> {
  const onTask = (snapshot: unknown) => {
    const id = snapshot && typeof snapshot === "object" ? (snapshot as { issueId?: unknown }).issueId : undefined;
    return !issueId || typeof id !== "string" || id === issueId;
  };
  const runs = await db.select({ id: heartbeatRuns.id, contextSnapshot: heartbeatRuns.contextSnapshot }).from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.agentId, agentId),
    eq(heartbeatRuns.status, "running"), eq(heartbeatRuns.driverKind, "muse_external"),
  ));
  const run = runs.find(r => onTask(r.contextSnapshot));
  if (run) return { runId: run.id };
  const assignments = await db.select({ runId: museRunnerAssignments.runId, contextSnapshot: heartbeatRuns.contextSnapshot })
    .from(museRunnerAssignments)
    .innerJoin(heartbeatRuns, eq(heartbeatRuns.id, museRunnerAssignments.runId))
    .where(and(
      eq(museRunnerAssignments.companyId, companyId), eq(museRunnerAssignments.agentId, agentId),
      or(
        inArray(museRunnerAssignments.status, ["claimed", "accepted"]),
        // An expired offer has no authority left (muse.ts refuses it), and nothing sweeps it to a final state.
        and(eq(museRunnerAssignments.status, "offered"), gt(museRunnerAssignments.expiresAt, new Date())),
      ),
    ));
  const assignment = assignments.find(a => onTask(a.contextSnapshot));
  return assignment ? { runId: assignment.runId } : null;
}
