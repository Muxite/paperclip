// automax patch (AUT-712): who is waiting on a queued run. Kept in its own file so upstream rebases stay clean.
// The dispatcher sorts by these after readiness and before priority and age:
//   1. the most open tasks blocked on the run's task;
//   2. an owner ask: the task was created by a board user, or a board user commented after the run was queued.
import { and, eq, gt, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { issueComments, issueRelations, issues, type Db } from "@paperclipai/db";

export type QueuedRunWaiterFacts = {
  /** Open tasks blocked on this run's task (issue_relations type "blocks", the blocked side still open). */
  blockedOpen: number;
  /** A board user created the task, or commented on it after the run was queued. */
  ownerAsk: boolean;
};

const CLOSED_STATUSES = ["done", "cancelled"];

/** Comparator for the dispatch sort: more blocked work first, then an owner ask first. Returns <0 when `left` goes first. */
export function queuedRunWaiterOrder(left: Partial<QueuedRunWaiterFacts>, right: Partial<QueuedRunWaiterFacts>): number {
  return (right.blockedOpen ?? 0) - (left.blockedOpen ?? 0) || Number(right.ownerAsk ?? false) - Number(left.ownerAsk ?? false);
}

/**
 * Waiter facts per run id. `runs` carries the run's issue and queue time. Two reads for the whole queue, no per-run queries.
 */
export async function queuedRunWaiterFacts(
  db: Db,
  companyId: string,
  runs: ReadonlyArray<{ id: string; createdAt: Date; issueId: string | null; issueCreatedByUser: boolean }>,
): Promise<Map<string, QueuedRunWaiterFacts>> {
  const result = new Map<string, QueuedRunWaiterFacts>();
  const issueIds = [...new Set(runs.flatMap(run => run.issueId ? [run.issueId] : []))];
  if (!issueIds.length) {
    for (const run of runs) result.set(run.id, { blockedOpen: 0, ownerAsk: run.issueCreatedByUser });
    return result;
  }
  const blockedRows = await db.select({ blocker: issueRelations.issueId, count: sql<number>`count(*)::int` })
    .from(issueRelations)
    .innerJoin(issues, eq(issueRelations.relatedIssueId, issues.id))
    .where(and(eq(issueRelations.companyId, companyId), eq(issueRelations.type, "blocks"),
      inArray(issueRelations.issueId, issueIds), notInArray(issues.status, CLOSED_STATUSES)))
    .groupBy(issueRelations.issueId);
  const blockedByIssue = new Map(blockedRows.map(row => [row.blocker, row.count]));
  const earliest = Math.min(...runs.map(run => run.createdAt.getTime()));
  const commentRows = await db.select({ issueId: issueComments.issueId, createdAt: issueComments.createdAt })
    .from(issueComments)
    .where(and(eq(issueComments.companyId, companyId), inArray(issueComments.issueId, issueIds),
      isNotNull(issueComments.authorUserId), gt(issueComments.createdAt, new Date(earliest))));
  for (const run of runs) {
    const commented = run.issueId !== null && commentRows.some(row =>
      row.issueId === run.issueId && row.createdAt.getTime() > run.createdAt.getTime());
    result.set(run.id, {
      blockedOpen: run.issueId ? blockedByIssue.get(run.issueId) ?? 0 : 0,
      ownerAsk: run.issueCreatedByUser || commented,
    });
  }
  return result;
}
