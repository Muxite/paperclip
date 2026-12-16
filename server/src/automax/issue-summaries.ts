// automax: one batched read of per-task extras the dense phone lists show (cost so far,
// comment count, last commenter). Ids in, summaries out, so a list never fans out per row.
// Lives outside routes/ on purpose: it is a fork-only endpoint, not part of upstream's API spec.
import type { Request, Router } from "express";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { costEvents, issueComments, issues, type Db } from "@paperclipai/db";
import { z } from "zod";
import { issueReadSqlCondition } from "../services/authorization.js";
import { assertCompanyAccess } from "../routes/authz.js";

export const AX_SUMMARY_MAX_IDS = 200;

const querySchema = z.object({
  ids: z.string().max(AX_SUMMARY_MAX_IDS * 40)
    .transform(value => value.split(",").map(id => id.trim().toLowerCase()).filter(Boolean))
    .pipe(z.array(z.string().guid()).min(1).max(AX_SUMMARY_MAX_IDS))
    .transform(ids => [...new Set(ids)]),
}).strict();

type ReadableIssue = Pick<typeof issues.$inferSelect,
  "id" | "companyId" | "projectId" | "parentId" | "assigneeAgentId" | "assigneeUserId" | "status" | "updatedAt" | "lastStatusDecisionId" | "statusVersion">;

export interface AxIssueSummary {
  issueId: string;
  assigneeAgentId: string | null;
  projectId: string | null;
  costCents: number;
  tokens: number;
  commentCount: number;
  lastComment: { agentId: string | null; userId: string | null; authorType: string | null; at: string } | null;
}

export function registerAxIssueSummariesRoute(router: Router, db: Db, options: {
  filterReadable: (req: Request, rows: ReadableIssue[]) => Promise<ReadableIssue[]>;
}) {
  router.get("/companies/:companyId/automax/issue-summaries", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    if (req.actor.type === "agent" && req.actor.source === "agent_key" && req.actor.keyScope?.kind === "task_bridge") {
      res.status(403).json({ error: "Task bridge keys cannot use company-wide issue list APIs" });
      return;
    }
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid issue summary query", details: parsed.error.issues });
      return;
    }
    const { ids } = parsed.data;
    const candidates = await db.select({
      id: issues.id, companyId: issues.companyId, projectId: issues.projectId, parentId: issues.parentId,
      assigneeAgentId: issues.assigneeAgentId, assigneeUserId: issues.assigneeUserId, status: issues.status,
      updatedAt: issues.updatedAt, lastStatusDecisionId: issues.lastStatusDecisionId, statusVersion: issues.statusVersion,
    }).from(issues).where(and(
      eq(issues.companyId, companyId), inArray(issues.id, ids), isNull(issues.hiddenAt),
      await issueReadSqlCondition(db, req.actor),
    ));
    const readableRows = await options.filterReadable(req, candidates);
    const byId = new Map(readableRows.map(issue => [issue.id, issue]));
    const readable = [...byId.keys()];
    res.setHeader("Cache-Control", "private, no-store");
    if (!readable.length) { res.json({ items: [] }); return; }

    const [costs, counts, lasts] = await Promise.all([
      db.select({ issueId: costEvents.issueId, cents: sql<string>`coalesce(sum(${costEvents.costCents}), 0)`,
        tokens: sql<string>`coalesce(sum(${costEvents.inputTokens} + ${costEvents.outputTokens}), 0)` })
        .from(costEvents)
        .where(and(eq(costEvents.companyId, companyId), inArray(costEvents.issueId, readable)))
        .groupBy(costEvents.issueId),
      db.select({ issueId: issueComments.issueId, n: sql<string>`count(*)` })
        .from(issueComments)
        .where(and(inArray(issueComments.issueId, readable), isNull(issueComments.deletedAt)))
        .groupBy(issueComments.issueId),
      db.selectDistinctOn([issueComments.issueId], {
        issueId: issueComments.issueId,
        agentId: sql<string | null>`coalesce(${issueComments.authorAgentId}, ${issueComments.derivedAuthorAgentId})`,
        userId: issueComments.authorUserId,
        authorType: issueComments.authorType,
        at: issueComments.createdAt,
      }).from(issueComments)
        .where(and(inArray(issueComments.issueId, readable), isNull(issueComments.deletedAt)))
        .orderBy(issueComments.issueId, sql`${issueComments.createdAt} desc`),
    ]);
    const cost = new Map(costs.map(row => [row.issueId, Number(row.cents) || 0]));
    const tokens = new Map(costs.map(row => [row.issueId, Number(row.tokens) || 0]));
    const count = new Map(counts.map(row => [row.issueId, Number(row.n) || 0]));
    const last = new Map(lasts.map(row => [row.issueId, row]));
    const items: AxIssueSummary[] = ids.filter(id => byId.has(id)).map(issueId => {
      const l = last.get(issueId), row = byId.get(issueId)!;
      return {
        issueId,
        assigneeAgentId: row.assigneeAgentId ?? null,
        projectId: row.projectId ?? null,
        costCents: Math.round((cost.get(issueId) ?? 0) * 100) / 100,
        tokens: tokens.get(issueId) ?? 0,
        commentCount: count.get(issueId) ?? 0,
        lastComment: l ? {
          agentId: l.agentId ?? null, userId: l.userId ?? null, authorType: l.authorType ?? null,
          at: new Date(l.at as unknown as string).toISOString(),
        } : null,
      };
    });
    res.json({ items });
  });
}
