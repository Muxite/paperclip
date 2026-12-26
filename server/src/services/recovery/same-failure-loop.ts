import { and, desc, eq, or, sql } from "drizzle-orm";
import { heartbeatRuns, type Db } from "@paperclipai/db";

// automax patch (AUT-491): stop restarting a task whose last runs all failed the same way.
// AUT-409 ran 147 times in a row on "Your workspace is out of credits": the restore path had no cap
// and the transient retry only capped the rate, so nothing ever stopped it.
export const SAME_FAILURE_STOP_RUNS = 5;

export type SameFailureRun = { status: string; errorCode: string | null; error: string | null };

// `runs` is newest first. Returns the repeated failure when the newest SAME_FAILURE_STOP_RUNS runs
// all failed with one error code and one error text. Any other run in between (a success, a running
// run, a different error) breaks the streak.
export function sameFailureLoop(runs: SameFailureRun[], limit = SAME_FAILURE_STOP_RUNS): { errorCode: string; error: string } | null {
  const window = runs.slice(0, limit);
  if (window.length < limit) return null;
  const [newest] = window;
  if (!newest || newest.status !== "failed" || !newest.errorCode) return null;
  const repeated = window.every(run => run.status === "failed" && run.errorCode === newest.errorCode && run.error === newest.error);
  return repeated ? { errorCode: newest.errorCode, error: newest.error ?? "" } : null;
}

export async function sameFailureLoopForIssue(db: Db, companyId: string, issueId: string) {
  const rows = await db.select({ status: heartbeatRuns.status, errorCode: heartbeatRuns.errorCode, error: heartbeatRuns.error })
    .from(heartbeatRuns)
    .where(and(eq(heartbeatRuns.companyId, companyId),
      or(sql`${heartbeatRuns.issueId}::text = ${issueId}`, sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`)))
    .orderBy(desc(heartbeatRuns.createdAt), desc(heartbeatRuns.id))
    .limit(SAME_FAILURE_STOP_RUNS);
  return sameFailureLoop(rows);
}
