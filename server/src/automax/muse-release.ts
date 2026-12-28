// automax (AUT-770): a person releases a Muse hold left by unfinished operations; closing a task never cancels an open Muse run.
import { and, eq, gt, inArray, or } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { heartbeatRuns, museRunnerAssignments } from "@paperclipai/db";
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
