// automax (AUT-952, step 1): a key of the owner's account can't answer, close or approve for the owner; the browser can.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvals, authUsers, boardApiKeys, companies, companyMemberships, createDb, issueLabels, issueThreadInteractions, issues, labels } from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { approvalRoutes } from "../routes/approvals.js";
import { issueRoutes } from "../routes/issues.js";
import { accessRoutes } from "../routes/access.js";
import { decisionRoutes } from "../routes/decisions.js";
import { secretRoutes } from "../routes/secrets.js";
import { mcpSkillsRoutes } from "../routes/mcp-skills.js";
import { toolGatewayRoutes } from "../routes/tool-gateway.js";
import { callerRules, heldBackFromOwner, OWNER_DECISION_PATHS, ownerAskGuard } from "./caller-rules.js";

const saved = process.env.AUTOMAX_CALLER_RULES;
const owner = "owner-user";

describe("only a browser speaks for the owner (AUT-952)", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb!: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  const companyId = randomUUID();
  const askLabel = randomUUID();

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-caller-rules-");
    db = createDb(tempDb.connectionString);
    await db.insert(companies).values({ id: companyId, name: "CR", issuePrefix: "CR", requireBoardApprovalForNewAgents: false });
    await db.insert(authUsers).values({ id: owner, name: "Owner", email: "owner@example.test", createdAt: new Date(), updatedAt: new Date() });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: owner, status: "active", membershipRole: "admin" });
    await db.insert(labels).values({ id: askLabel, companyId, name: "owner-ask", color: "#000000" });
  }, 60_000);
  afterAll(async () => { await tempDb?.cleanup(); });
  beforeEach(() => { process.env.AUTOMAX_CALLER_RULES = "on"; });
  afterEach(() => { if (saved === undefined) delete process.env.AUTOMAX_CALLER_RULES; else process.env.AUTOMAX_CALLER_RULES = saved; });

  function as(source: string) {
    const server = express();
    server.use(express.json());
    server.use((req, _res, next) => {
      req.actor = { type: "board", userId: owner, companyIds: [companyId], isInstanceAdmin: false, source,
        memberships: [{ companyId, membershipRole: "admin", status: "active" }] } as never;
      next();
    });
    server.use("/api", issueRoutes(db, {} as any), approvalRoutes(db),
      accessRoutes(db, { deploymentMode: "authenticated", deploymentExposure: "private", bindHost: "127.0.0.1", allowedHostnames: [] }),
      decisionRoutes(db, {} as any), secretRoutes(db), mcpSkillsRoutes(db, {} as any), toolGatewayRoutes(db, {} as any));
    server.use(errorHandler);
    return server;
  }
  async function task(ask: boolean) {
    const id = randomUUID();
    await db.insert(issues).values({ id, companyId, identifier: `CR-${id.slice(0, 6)}`, title: "Question", status: "todo", assigneeUserId: owner });
    if (ask) await db.insert(issueLabels).values({ issueId: id, labelId: askLabel, companyId });
    return id;
  }
  const status = async (id: string) => (await db.select().from(issues).where(eq(issues.id, id)))[0]!.status;

  it("a key can't make a key or approve one; the owner's browser can make one", async () => {
    const make = (source: string) => request(as(source)).post("/api/board-api-keys").send({ name: "timers" });
    const approve = (source: string) => request(as(source)).post(`/api/cli-auth/challenges/${randomUUID()}/approve`).send({ token: "x".repeat(32) });
    for (const refused of [await make("board_key"), await approve("board_key"), await make("mcp_oauth")]) {
      expect(refused.status).toBe(403);
      expect(refused.body.details).toMatchObject({ code: "owner_browser_only" });
    }
    expect(await db.select().from(boardApiKeys)).toHaveLength(0);
    expect((await make("session")).status).toBe(201);
    expect(await db.select().from(boardApiKeys)).toHaveLength(1);
    // The browser gets past the rule and is told that this link doesn't exist.
    expect((await approve("session")).body.details?.code).not.toBe("owner_browser_only");
  }, 60_000);

  it("a key can't close a question for the owner; the owner's browser can", async () => {
    const id = await task(true);
    expect((await request(as("board_key")).patch(`/api/issues/${id}`).send({ status: "done" })).status).toBe(409);
    expect(await status(id)).toBe("todo");
    expect((await request(as("session")).patch(`/api/issues/${id}`).send({ status: "done" })).status).toBe(200);
    expect(await status(id)).toBe("done");
  }, 60_000);

  it("a key still does ordinary work, comments on a question without moving it, and withdraws one that is not needed", async () => {
    const plain = await task(false);
    expect((await request(as("board_key")).patch(`/api/issues/${plain}`).send({ status: "done" })).status).toBe(200);
    const id = await task(true);
    expect((await request(as("board_key")).post(`/api/issues/${id}/comments`).send({ body: "A note." })).status).toBe(201);
    expect(await status(id)).toBe("todo");
    const release = await request(as("board_key")).post(`/api/issues/${id}/owner-ask/release`)
      .send({ action: "withdraw", reason: "the build went live by itself at 10:00 UTC" });
    expect(release.status).toBe(200);
    expect(await status(id)).toBe("cancelled");
  }, 60_000);

  it("a key decides no card and no approval, and nothing changes", async () => {
    const id = await task(false);
    const [card] = await db.insert(issueThreadInteractions).values({ companyId, issueId: id, kind: "request_confirmation", status: "pending",
      payload: { version: 1, prompt: "Go ahead?" } } as never).returning();
    const [approval] = await db.insert(approvals).values({ companyId, type: "request_board_approval", status: "pending", payload: {} }).returning();
    for (const path of OWNER_DECISION_PATHS.interactions) {
      const res = await request(as("board_key")).post(`/api${path.replace(":id", id).replace(":interactionId", card!.id)}`).send({});
      expect([path, res.status]).toEqual([path, 403]);
    }
    for (const path of OWNER_DECISION_PATHS.approvals) {
      const res = await request(as("board_key")).post(`/api${path.replace(":id", approval!.id)}`).send({});
      expect([path, res.status]).toEqual([path, 403]);
    }
    expect((await db.select().from(issueThreadInteractions).where(eq(issueThreadInteractions.id, card!.id)))[0]!.status).toBe("pending");
    expect((await db.select().from(approvals).where(eq(approvals.id, approval!.id)))[0]!.status).toBe("pending");
    expect((await request(as("session")).post(`/api/approvals/${approval!.id}/reject`).send({})).status).toBe(200);
  }, 60_000);

  it("a key is refused on invites and join approval, and the browser is let through the guard", async () => {
    const zero = "00000000-0000-4000-8000-000000000000";
    for (const path of [`/companies/${companyId}/invites`, `/companies/${companyId}/join-requests/${zero}/approve`]) {
      const key = await request(as("board_key")).post(`/api${path}`).send({});
      expect([path, key.status, key.body?.code ?? key.body?.error?.code]).toEqual([path, 403, "owner_browser_only"]);
      const browser = await request(as("session")).post(`/api${path}`).send({});
      expect([path, browser.status === 403 && browser.body?.code === "owner_browser_only"]).toEqual([path, false]);
    }
  }, 60_000);

  it("a key is refused on decide, dismiss and the other approve routes; the browser gets past the guard", async () => {
    const zero = "00000000-0000-4000-8000-000000000000";
    const paths = [`/decisions/${zero}/decide`, `/decisions/${zero}/dismiss`, `/companies/${companyId}/secret-proposals/${zero}/approve`,
      `/companies/${companyId}/secret-proposals/${zero}/reject`, `/tool-gateway/action-requests/${zero}/approve`,
      `/companies/${companyId}/mcp-skills/${zero}/approve`];
    for (const path of paths) {
      for (const source of ["board_key", "mcp_oauth"]) {
        const key = await request(as(source)).post(`/api${path}`).send({});
        expect([path, source, key.status, key.body?.details?.code]).toEqual([path, source, 403, "owner_browser_only"]);
      }
      const browser = await request(as("session")).post(`/api${path}`).send({});
      expect([path, browser.body?.details?.code === "owner_browser_only"]).toEqual([path, false]);
    }
  }, 60_000);

  it("every other owner route names the guard (their services need more than this test builds)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const routes: Array<[string, string]> = [["decisions.ts", "/decisions/:id/decide"], ["decisions.ts", "/decisions/:id/dismiss"],
      ["agents.ts", "/agents/:id/approve"], ["agents.ts", "/agents/:id/keys\""], ["secrets.ts", "secret-proposals/:id/approve"],
      ["secrets.ts", "secret-proposals/:id/reject"], ["tool-gateway.ts", "action-requests/:id/approve"], ["mcp-skills.ts", "mcp-skills/:skillId/approve"]];
    for (const [file, path] of routes) {
      const line = readFileSync(resolve(here, "../routes", file), "utf8").split("\n").find((l) => l.includes("router.post(") && l.includes(path.replace('\\"', "")));
      expect([file, path, /ownerDecidesInBrowser|ownerMakesKeysInBrowser/.test(line ?? "")]).toEqual([file, path, true]);
    }
  });

  it("watch and off refuse nothing, and agents and the browser are never held back here", async () => {
    for (const mode of ["watch", "off", undefined]) {
      if (mode) process.env.AUTOMAX_CALLER_RULES = mode; else delete process.env.AUTOMAX_CALLER_RULES;
      const id = await task(true);
      expect((await request(as("board_key")).patch(`/api/issues/${id}`).send({ status: "done" })).status).toBe(200);
    }
    expect(callerRules({ AUTOMAX_CALLER_RULES: "yes" })).toBe("off");
    process.env.AUTOMAX_CALLER_RULES = "on";
    expect(heldBackFromOwner({ type: "agent", source: "agent_jwt" }, "x")).toBe(false);
    expect(heldBackFromOwner({ type: "board", source: "session" }, "x")).toBe(false);
    expect(ownerAskGuard({ type: "board", source: "session" }, "x")).toBe(false); // no question is looked up for the owner
    expect(ownerAskGuard({ type: "board", source: "board_key" }, "x")).toBeTypeOf("function");
    delete process.env.AUTOMAX_CALLER_RULES;
    expect(ownerAskGuard({ type: "board", source: "board_key" }, "x")).toBe(false);
  }, 60_000);
});
