// automax (docs/MUSE.md, rule 3): a lost Muse run stops its own question, not the next one. Its assignment is fenced, so
// Muse can do nothing more under it. Off until the owner agrees: AUTOMAX_MUSE_LOST_RUN=continue.
import { and, eq, inArray } from "drizzle-orm";
import { externalAgentHolds, heartbeatRuns, museRunnerAssignments as assignments, museRunnerOperations as operations, type Db } from "@paperclipai/db";

const ENDED = new Set(["succeeded", "failed", "cancelled", "timed_out", "interrupted"]);

export const museLostRunsContinue = (env: NodeJS.ProcessEnv = process.env) => env.AUTOMAX_MUSE_LOST_RUN === "continue";

/** True only when the run ended, its access is withdrawn, and everything left unfinished could only read. */
export async function museHoldIsHarmless(db: Pick<Db, "select">, hold: Pick<typeof externalAgentHolds.$inferSelect,
  "provider" | "assignmentId" | "companyId" | "runId" | "nativeEffectsUnknown">): Promise<boolean> {
  if (hold.provider !== "muse" || !museLostRunsContinue()) return false;
  const [row] = await db.select({ assignment: assignments.status, run: heartbeatRuns.status }).from(assignments)
    .innerJoin(heartbeatRuns, eq(heartbeatRuns.id, assignments.runId))
    .where(and(eq(assignments.id, hold.assignmentId), eq(assignments.companyId, hold.companyId), eq(assignments.runId, hold.runId)));
  if (!row || row.assignment !== "fenced" || !ENDED.has(row.run)) return false;
  const open = await db.select({ command: operations.command }).from(operations).where(and(
    eq(operations.assignmentId, hold.assignmentId), inArray(operations.status, ["reserved", "dispatched", "pending", "unknown"])));
  // Unknown effects with nothing to point at is not proof of anything.
  if (!open.length) return !hold.nativeEffectsUnknown;
  const { museOperationOnlyReads } = await import("../services/native-runtime/paperclip-runner-tool-authority.js");
  return open.every(({ command }) => command.action === "tool"
    && museOperationOnlyReads(String((command.input as { name?: unknown } | undefined)?.name ?? "")));
}
