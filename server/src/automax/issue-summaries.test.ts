import express from "express";
import request from "supertest";
import type { Db } from "@paperclipai/db";
import { describe, expect, it, vi } from "vitest";
import { registerAxIssueSummariesRoute } from "./issue-summaries.js";

vi.mock("../services/authorization.js", () => ({ issueReadSqlCondition: async () => undefined }));

const companyId = "11111111-1111-4111-8111-111111111111";
const issueId = "22222222-2222-4222-8222-222222222222";

function app(actor: Record<string, unknown>, readable: unknown[] = []) {
  const server = express(), router = express.Router();
  const db = { select: () => ({ from: () => ({ where: async () => readable }) }) } as unknown as Db;
  server.use((req, _res, next) => { req.actor = { companyId, ...actor } as never; next(); });
  registerAxIssueSummariesRoute(router, db, { filterReadable: async (_req, rows) => rows });
  server.use("/api", router);
  return server;
}

const board = { type: "board", userId: "u", source: "session", companyIds: [companyId], isInstanceAdmin: true };

describe("automax issue summaries", () => {
  it("rejects ids that are not uuids", async () => {
    const res = await request(app(board)).get(`/api/companies/${companyId}/automax/issue-summaries?ids=nope`);
    expect(res.status).toBe(400);
  });

  it("refuses task bridge keys", async () => {
    const res = await request(app({ type: "agent", agentId: "a", source: "agent_key", keyScope: { kind: "task_bridge" } }))
      .get(`/api/companies/${companyId}/automax/issue-summaries?ids=${issueId}`);
    expect(res.status).toBe(403);
  });

  it("returns no items when nothing is readable", async () => {
    const res = await request(app(board)).get(`/api/companies/${companyId}/automax/issue-summaries?ids=${issueId}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  });
});
