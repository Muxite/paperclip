// automax: the batched issue summaries endpoint against a real database.
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agents, companies, costEvents, createDb, issueComments, issues } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { AX_SUMMARY_MAX_IDS, registerAxIssueSummariesRoute } from "./issue-summaries.js";

vi.mock("../services/authorization.js", () => ({ issueReadSqlCondition: async () => undefined }));

const support = await getEmbeddedPostgresTestSupport();
const describeDb = support.supported ? describe : describe.skip;

describeDb("automax issue summaries (database)", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db!: ReturnType<typeof createDb>;
  const companyId = randomUUID(), otherCompanyId = randomUUID();
  const makerId = randomUUID(), leadId = randomUUID();
  const busy = randomUUID(), quiet = randomUUID(), hidden = randomUUID(), foreign = randomUUID(), unreadable = randomUUID();

  const app = (filterOut: string[] = []) => {
    const server = express(), router = express.Router();
    server.use((req, _res, next) => {
      req.actor = { type: "board", userId: "u", source: "session", companyIds: [companyId], isInstanceAdmin: false } as never;
      next();
    });
    registerAxIssueSummariesRoute(router, db, { filterReadable: async (_req, rows) => rows.filter(r => !filterOut.includes(r.id)) });
    server.use("/api", router);
    server.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response,
      _next: express.NextFunction) => { res.status(err.status ?? 500).json({ error: err.message }); });
    return server;
  };
  const get = (ids: string[], filterOut: string[] = []) =>
    request(app(filterOut)).get(`/api/companies/${companyId}/automax/issue-summaries?ids=${ids.join(",")}`);

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-ax-summaries-");
    db = createDb(tempDb.connectionString);
    for (const [id, prefix] of [[companyId, "AXS"], [otherCompanyId, "AXO"]] as const) {
      await db.insert(companies).values({ id, name: prefix, issuePrefix: prefix, requireBoardApprovalForNewAgents: false });
    }
    for (const [id, name] of [[makerId, "Maker"], [leadId, "Lead"]] as const) {
      await db.insert(agents).values({ id, companyId, name, role: "engineer", status: "active", adapterType: "codex_local",
        adapterConfig: {}, runtimeConfig: {}, permissions: {} });
    }
    await db.insert(issues).values([
      { id: busy, companyId, title: "Busy", assigneeAgentId: makerId },
      { id: quiet, companyId, title: "Quiet" },
      { id: hidden, companyId, title: "Hidden", hiddenAt: new Date() },
      { id: foreign, companyId: otherCompanyId, title: "Other company" },
      { id: unreadable, companyId, title: "Not for this actor" },
    ]);
    const at = (min: number) => new Date(Date.UTC(2026, 11, 16, 12, min));
    const cost = (issueId: string, cents: number, input: number, output: number) => ({ companyId, agentId: makerId, issueId,
      provider: "openai", model: "m", costCents: cents, inputTokens: input, cachedInputTokens: 999, outputTokens: output,
      occurredAt: at(0) });
    await db.insert(costEvents).values([cost(busy, 12.345, 100, 50), cost(busy, 0.001, 1, 2), cost(unreadable, 99, 1, 1)]);
    await db.insert(issueComments).values([
      { companyId, issueId: busy, body: "first", authorType: "user", authorUserId: "u", createdAt: at(1) },
      { companyId, issueId: busy, body: "derived", authorType: "user", authorUserId: "local-board", derivedAuthorAgentId: leadId,
        createdAt: at(2) },
      { companyId, issueId: busy, body: "latest by agent", authorType: "agent", authorAgentId: makerId, createdAt: at(3) },
      { companyId, issueId: busy, body: "deleted, newest", authorType: "user", authorUserId: "u", createdAt: at(4),
        deletedAt: at(5) },
    ]);
  }, 60_000);

  afterAll(async () => { await tempDb?.cleanup(); });

  it("sums cost and tokens, counts live comments and names the newest live commenter", async () => {
    const res = await get([busy]);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body.items).toEqual([{
      issueId: busy, assigneeAgentId: makerId, projectId: null,
      costCents: 12.35, tokens: 153, commentCount: 3,
      lastComment: { agentId: makerId, userId: null, authorType: "agent", at: "2026-12-16T12:03:00.000Z" },
    }]);
  });

  it("falls back to the derived author when a sentinel user wrote the newest comment", async () => {
    await db.insert(issueComments).values({ companyId, issueId: quiet, body: "x", authorType: "user", authorUserId: "local-board",
      derivedAuthorAgentId: leadId, createdAt: new Date(Date.UTC(2026, 11, 16, 13)) });
    const res = await get([quiet]);
    expect(res.body.items[0]).toMatchObject({ commentCount: 1, costCents: 0, tokens: 0,
      lastComment: { agentId: leadId, userId: "local-board" } });
  });

  it("keeps request order, dedupes, and drops hidden, foreign, unknown and unreadable ids", async () => {
    const res = await get([quiet, busy, busy.toUpperCase(), hidden, foreign, randomUUID(), unreadable], [unreadable]);
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { issueId: string }) => i.issueId)).toEqual([quiet, busy]);
  });

  it("returns zeros and no last comment for a task with no activity", async () => {
    const fresh = randomUUID();
    await db.insert(issues).values({ id: fresh, companyId, title: "Fresh" });
    const res = await get([fresh]);
    expect(res.body.items).toEqual([{ issueId: fresh, assigneeAgentId: null, projectId: null, costCents: 0, tokens: 0,
      commentCount: 0, lastComment: null }]);
  });

  it("accepts the max batch and rejects one more", async () => {
    const ids = Array.from({ length: AX_SUMMARY_MAX_IDS }, () => randomUUID());
    expect((await get(ids)).status).toBe(200);
    expect((await get([...ids, randomUUID()])).status).toBe(400);
    expect((await get([])).status).toBe(400);
  });

  it("refuses a company the actor cannot access", async () => {
    const res = await request(app()).get(`/api/companies/${otherCompanyId}/automax/issue-summaries?ids=${foreign}`);
    expect(res.status).toBe(403);
  });
});
