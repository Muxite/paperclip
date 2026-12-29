// automax (AUT-825): was a task put in backlog after this run had been queued for it? The task row has no time for its
// last status change, so the feed's own line for the move is read (indexed by company, entity and time).
import { activityLog, heartbeatRuns, type Db } from "@paperclipai/db";
import { and, eq, gt, sql } from "drizzle-orm";

export async function taskParkedAfterRunQueued(db: Pick<Db, "select">, input: { companyId: string; issueId: string; runId: string }): Promise<boolean> {
  const [move] = await db.select({ id: activityLog.id }).from(activityLog)
    .innerJoin(heartbeatRuns, and(eq(heartbeatRuns.id, input.runId), eq(heartbeatRuns.companyId, input.companyId)))
    .where(and(eq(activityLog.companyId, input.companyId), eq(activityLog.entityType, "issue"), eq(activityLog.entityId, input.issueId),
      eq(activityLog.action, "issue.updated"), sql`${activityLog.details}->>'status' = 'backlog'`,
      sql`${activityLog.details}->'_previous'->>'status' <> 'backlog'`,
      gt(activityLog.createdAt, heartbeatRuns.createdAt))).limit(1);
  return Boolean(move);
}
