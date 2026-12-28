import { and, desc, eq, notInArray, or, sql } from "drizzle-orm";
import { heartbeatRuns, type Db } from "@paperclipai/db";

// automax patch (AUT-491): stop restarting a task whose last runs all failed the same way.
// AUT-409 ran 147 times in a row on "Your workspace is out of credits": the restore path had no cap
// and the transient retry only capped the rate, so nothing ever stopped it.
//
// Rule, newest run first:
// - Neutral, skipped (neither counted nor breaking): cancelled, queued, running, scheduled_retry.
//   A cancel is an operator or system action, not a verdict on the work; the others have not finished.
// - Counted: failed, with the same errorCode and the same error text as the newest counted run.
// - Breaking (the streak ends before the window fills): succeeded, a failure with a different error or
//   no error code, and timed_out / interrupted.
// - The window is the newest SAME_FAILURE_STOP_RUNS counted-or-breaking runs. Five counted runs in a row stop the loop.
// Reset rule: any counted-or-breaking run that is not a counted failure ends the streak: a succeeded run,
// timed_out, interrupted, a failure with no error code, or a failure with a different error text. Nothing else
// resets it. There is no time bound: a quiet gap must not let a credit-refused task restart five more times.
// A blocked task stays blocked; this check gates automatic restores and transient retries only, so a manual wake still runs.
// Known gap (not changed here): a cycle made only of neutral runs (cancelled provider waits, scheduled retries)
// never fills the window. The restore path defers provider-quota lockouts before this check; nothing else covers it.
export const SAME_FAILURE_STOP_RUNS = 5;

export const NEUTRAL_RUN_STATUSES = ["cancelled", "queued", "running", "scheduled_retry"] as const;

export type SameFailureRun = { status: string; errorCode: string | null; error: string | null };

// Same failure, different ids: an error text often carries the run id, a timestamp or a hash of the moment.
// Those are replaced before the comparison, and nothing else is: the words, numbers and error code must match.
// Order matters: timestamps first (their digits would otherwise read as hex), then UUIDs, then long hex runs.
export function normalizeErrorText(text: string): string {
  return text
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/gi, "<time>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<hex>");
}

// `runs` is newest first. Returns the repeated failure when the newest SAME_FAILURE_STOP_RUNS counted runs
// all failed with one error code and one error text (neutral runs are skipped, see the header).
export function sameFailureLoop(runs: SameFailureRun[], limit = SAME_FAILURE_STOP_RUNS): { errorCode: string; error: string } | null {
  const neutral = new Set<string>(NEUTRAL_RUN_STATUSES);
  const window = runs.filter(run => !neutral.has(run.status)).slice(0, limit);
  if (window.length < limit) return null;
  const [newest] = window;
  if (!newest || newest.status !== "failed" || !newest.errorCode) return null;
  const newestText = normalizeErrorText(newest.error ?? "");
  const repeated = window.every(run => run.status === "failed" && run.errorCode === newest.errorCode
    && normalizeErrorText(run.error ?? "") === newestText);
  return repeated ? { errorCode: newest.errorCode, error: newest.error ?? "" } : null;
}

export async function sameFailureLoopForIssue(db: Db, companyId: string, issueId: string) {
  const rows = await db.select({ status: heartbeatRuns.status, errorCode: heartbeatRuns.errorCode, error: heartbeatRuns.error })
    .from(heartbeatRuns)
    .where(and(eq(heartbeatRuns.companyId, companyId),
      notInArray(heartbeatRuns.status, [...NEUTRAL_RUN_STATUSES]),
      or(sql`${heartbeatRuns.issueId}::text = ${issueId}`, sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`)))
    .orderBy(desc(heartbeatRuns.createdAt), desc(heartbeatRuns.id))
    .limit(SAME_FAILURE_STOP_RUNS);
  return sameFailureLoop(rows);
}
