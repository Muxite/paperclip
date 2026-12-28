// automax (AUT-770): a person releases a Muse hold left by unfinished operations; closing a task never cancels an open Muse run.
import { and, eq, gt, inArray, or } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { heartbeatRuns, issues, museRunnerAssignments } from "@paperclipai/db";
import { conflict, forbidden, HttpError } from "../errors.js";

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
 * the run ends normally. It is never refused silently and never dropped.
 */
/** Only the worker of the open run, acting from that run, may have its close deferred. Anyone else is refused. */
export function isOwnRunCloseDeferrable(
  actor: { type?: string | null; runId?: string | null } | null | undefined,
  open: { runId: string } | null,
): boolean {
  return actor?.type === "agent" && !!open && !!actor.runId && actor.runId === open.runId;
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

export async function deferMuseClose(db: Db, runId: string, close: DeferredMuseClose): Promise<void> {
  const [row] = await db.select({ contextSnapshot: heartbeatRuns.contextSnapshot })
    .from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
  const snapshot = (row?.contextSnapshot && typeof row.contextSnapshot === "object" ? row.contextSnapshot : {}) as Record<string, unknown>;
  await db.update(heartbeatRuns).set({ contextSnapshot: { ...snapshot, museDeferredClose: close } })
    .where(eq(heartbeatRuns.id, runId));
}

/** Called when a run reaches a terminal state. Applies the deferred close if it still holds, then clears the deferral. */
export async function applyDeferredMuseClose(db: Db, run: { id: string; status: string; contextSnapshot: unknown }): Promise<boolean> {
  const d = deferredMuseCloseOf(run.contextSnapshot);
  if (!d) return false;
  const [issue] = await db.select({ status: issues.status, assigneeAgentId: issues.assigneeAgentId })
    .from(issues).where(eq(issues.id, d.issueId));
  const apply = shouldApplyDeferredMuseClose(run, issue ?? null);
  if (apply) {
    const now = new Date();
    await db.update(issues).set({
      status: d.status,
      updatedAt: now,
      ...(d.status === "done" ? { completedAt: now } : {}),
      ...(d.status === "cancelled" ? { cancelledAt: now } : {}),
    }).where(eq(issues.id, d.issueId));
  }
  const snapshot = { ...(run.contextSnapshot as Record<string, unknown>) };
  delete snapshot.museDeferredClose;
  await db.update(heartbeatRuns).set({ contextSnapshot: snapshot }).where(eq(heartbeatRuns.id, run.id));
  return apply;
}

/** A close (done or cancelled) would cancel an open Muse run and fence the worker. Refuse it and name the run. */
export function museCloseRefusal(status: string, open: { runId: string } | null): HttpError | null {
  if (!open || (status !== "done" && status !== "cancelled")) return null;
  return conflict(
    `Muse run ${open.runId} is still open on this task. Wait for the run to end, then close the task. Closing now cancels the run and locks Muse out of all new work. (A worker closing its own task during its run is queued instead: see muse_close_deferred.)`,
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
