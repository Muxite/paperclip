// automax (docs/MUSE.md, rule 2): proof that Muse never took a question, so a fresh run may ask it again.
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { museRunnerAssignments as assignments, museRunnerOperations as operations, type Db } from "@paperclipai/db";

type Run = { id: string; companyId: string; driverKind: string | null };

/** True only when the offer ran out, no offer of this run has an accept time, and no operation was ever recorded. */
export async function museNeverAccepted(db: Pick<Db, "select">, run: Run, failure: { originalFailureCode?: unknown } | null): Promise<boolean> {
  if (run.driverKind !== "muse_external" || failure?.originalFailureCode !== "muse_assignment_expired") return false;
  const mine = and(eq(assignments.runId, run.id), eq(assignments.companyId, run.companyId));
  const [offer] = await db.select({ id: assignments.id }).from(assignments).where(mine).limit(1);
  if (!offer) return false;
  const [taken] = await db.select({ id: assignments.id }).from(assignments).where(and(mine, or(
    isNotNull(assignments.claimedAt), isNotNull(assignments.nativeAcceptedAt), isNotNull(assignments.acceptedResultAt),
    sql`exists (select 1 from ${operations} where ${operations.assignmentId} = ${assignments.id})`))).limit(1);
  return !taken;
}
