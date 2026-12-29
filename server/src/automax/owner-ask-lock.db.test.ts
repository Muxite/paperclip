// automax (AUT-844): an agent may not move an open ask for the owner; the owner may; withdraw and reroute may.
// Replays the case that broke on 2026-12-28: clear the owner, assign an agent, close it as done or cancelled.
import { randomUUID } from "node:crypto";
import express from "express";
import { and, eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activityLog, agents, companies, companyMemberships, createDb, heartbeatRuns, issueComments, issueLabels, issues, labels,
} from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { issueRoutes } from "../routes/issues.js";
import { issueService } from "../services/issues.js";

describe("owner asks stay with the owner (AUT-844)", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb!: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  const companyId = randomUUID();
  const agentA = randomUUID();
  const agentB = randomUUID();
  const runId = randomUUID();
  const askLabel = randomUUID();
  const handLabel = randomUUID();
  const owner = "owner-user";

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-owner-ask-lock-");
    db = createDb(tempDb.connectionString);
    await db.insert(companies).values({ id: companyId, name: "OAL", issuePrefix: "OAL", requireBoardApprovalForNewAgents: false });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: owner, status: "active", membershipRole: "admin" });
    for (const [id, name] of [[agentA, "Keeper"], [agentB, "Vision"]] as const) {
      await db.insert(agents).values({ id, companyId, name, role: "engineer", status: "active", adapterType: "codex_local",
        adapterConfig: {}, runtimeConfig: {}, permissions: {} });
    }
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId: agentA, status: "running", invocationSource: "assignment", contextSnapshot: {} });
    await db.insert(labels).values([
      { id: askLabel, companyId, name: "owner-ask", color: "#000000" },
      { id: handLabel, companyId, name: "hand-over", color: "#111111" },
    ]);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  let seq = 0;
  async function ask(opts: { status?: string; owner?: string | null; description?: string; labelled?: boolean } = {}) {
    seq += 1;
    const id = randomUUID();
    await db.insert(issues).values({ id, companyId, identifier: `OAL-${seq}`, title: `Ask ${seq}`, status: opts.status ?? "todo",
      assigneeUserId: opts.owner === undefined ? owner : opts.owner, description: opts.description ?? "**Do this:** run the thing\n\n**Why you:** it is the owner's account" });
    if (opts.labelled !== false) await db.insert(issueLabels).values({ issueId: id, labelId: askLabel, companyId });
    return id;
  }
  async function row(id: string) {
    const [r] = await db.select().from(issues).where(eq(issues.id, id));
    return r!;
  }

  function app(actor: Express.Request["actor"]) {
    const server = express();
    server.use(express.json());
    server.use((req, _res, next) => { req.actor = actor; next(); });
    server.use("/api", issueRoutes(db, {} as any));
    server.use(errorHandler);
    return server;
  }
  const agent = (id = agentA): Express.Request["actor"] => ({ type: "agent", agentId: id, companyId, runId, source: "agent_jwt" }) as never;
  const board: Express.Request["actor"] = { type: "board", userId: owner, companyIds: [companyId],
    memberships: [{ companyId, membershipRole: "admin", status: "active" }], isInstanceAdmin: false, source: "session" } as never;

  describe("agent moves on an open ask are refused", () => {
    it("the replayed case: clear the owner, assign an agent, close as done", async () => {
      const id = await ask();
      const res = await request(app(agent())).patch(`/api/issues/${id}`)
        .send({ status: "done", assigneeUserId: null, assigneeAgentId: agentA });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain("ask for the owner");
      expect(res.body.error).toContain("scripts/ask-owner withdraw OAL-");
      const after = await row(id);
      expect(after.status).toBe("todo");
      expect(after.assigneeUserId).toBe(owner);
      expect(after.assigneeAgentId).toBeNull();
    });

    it("the same for cancel", async () => {
      const id = await ask();
      const res = await request(app(agent())).patch(`/api/issues/${id}`).send({ status: "cancelled" });
      expect(res.status).toBe(409);
      expect((await row(id)).status).toBe("todo");
    });

    it("an agent cannot strip the owner-ask label to get round the lock", async () => {
      const id = await ask();
      const res = await request(app(agent())).patch(`/api/issues/${id}`).send({ status: "done", labelIds: [] });
      expect(res.status).toBe(409);
      expect((await row(id)).status).toBe("todo");
    });

    it("an agent cannot take the ask by checkout", async () => {
      const id = await ask();
      const res = await request(app(agent())).post(`/api/issues/${id}/checkout`).send({ agentId: agentA, expectedStatuses: ["todo"] });
      expect(res.status).toBe(409);
      expect((await row(id)).assigneeAgentId).toBeNull();
    });

    it("an agent cannot reopen a closed ask for the owner by comment", async () => {
      const id = await ask({ status: "done" });
      const res = await request(app(agent())).post(`/api/issues/${id}/comments`).send({ body: "Please look again.", reopen: true });
      expect(res.status).toBe(409);                    // refused: a closed task with no agent cannot take a follow-up
      expect((await row(id)).status).toBe("done");
    });

    it("an agent cannot reopen a closed ask for the owner by PATCH, and the lock says so", async () => {
      const id = await ask({ status: "done" });
      const res = await request(app(agent())).patch(`/api/issues/${id}`).send({ status: "todo" });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain("ask for the owner");
      expect((await row(id)).status).toBe("done");
    });

    it("an agent cannot delete an open ask for the owner", async () => {
      const id = await ask();
      const res = await request(app(agent())).delete(`/api/issues/${id}`);
      expect(res.status).toBe(409);
      expect((await row(id)).status).toBe("todo");
    });

    it("an agent cannot delete the owner-ask label, which would unmark every ask for the owner", async () => {
      const res = await request(app(agent())).delete(`/api/labels/${askLabel}`);
      expect(res.status).toBe(409);
      const [still] = await db.select().from(labels).where(eq(labels.id, askLabel));
      expect(still?.name).toBe("owner-ask");
    });

    it("an agent cannot release an ask for the owner (the release route can move it to todo)", async () => {
      const id = await ask({ status: "in_progress" });
      const res = await request(app(agent())).post(`/api/issues/${id}/release`);
      expect(res.status).toBe(409);
      expect((await row(id)).status).toBe("in_progress");
    });

    it("an agent's approval of an ask in review posts but does not approve it", async () => {
      const id = await ask({ status: "in_review" });
      await db.update(issues).set({ executionState: { status: "pending", currentParticipant: { type: "agent", agentId: agentA } } })
        .where(eq(issues.id, id));
      const res = await request(app(agent())).post(`/api/issues/${id}/comments`)
        .send({ body: "## Review: APPROVED\n\nThe login is verified." });
      expect(res.status).toBe(201);
      expect((await row(id)).status).toBe("in_review");
    });

    it("an agent's comment posts but does not move the ask", async () => {
      const id = await ask({ status: "blocked" });
      const res = await request(app(agent())).post(`/api/issues/${id}/comments`).send({ body: "Still waiting on the owner.", status: "todo" });
      expect(res.status).toBe(201);
      expect((await row(id)).status).toBe("blocked");
    });

    it("the service refuses the same move for internal callers that pass an agent", async () => {
      const id = await ask();
      const svc = issueService(db);
      await expect(svc.update(id, { status: "done", actorAgentId: agentA, actorRunId: runId })).rejects.toThrow("ask for the owner");
      expect((await row(id)).status).toBe("todo");
    });
  });

  describe("the owner and the two agent moves still work", () => {
    it("the owner's own close passes", async () => {
      const id = await ask();
      const res = await request(app(board)).patch(`/api/issues/${id}`).send({ status: "done" });
      expect(res.status).toBe(200);
      expect((await row(id)).status).toBe("done");
    });

    it("an ordinary task that is not an ask is not locked", async () => {
      const id = await ask({ owner: null, labelled: false });
      await db.update(issues).set({ assigneeAgentId: agentA }).where(eq(issues.id, id));
      const res = await request(app(agent())).patch(`/api/issues/${id}`).send({ status: "done" });
      expect(res.status).toBe(200);
    });

    it("withdraw cancels the ask with the reason, never as a yes", async () => {
      const id = await ask();
      const res = await request(app(agent())).post(`/api/issues/${id}/owner-ask/release`)
        .send({ action: "withdraw", reason: "the login ran at 09:00 on jifan and the file is in the drive" });
      expect(res.status).toBe(200);
      const after = await row(id);
      expect(after.status).toBe("cancelled");
      const [log] = await db.select().from(activityLog).where(and(
        eq(activityLog.entityId, id), eq(activityLog.action, "issue.owner_ask_released")));
      expect(log?.details).toMatchObject({ action: "withdraw" });
    });

    it("the owner's own withdraw and reroute are recorded under the owner's name", async () => {
      for (const body of [
        { action: "withdraw", reason: "the login ran at 09:00 on jifan" },
        { action: "reroute", reason: "a routine step that an agent can do", toAgentId: agentB },
      ]) {
        const id = await ask();
        const res = await request(app(board)).post(`/api/issues/${id}/owner-ask/release`).send(body);
        expect(res.status).toBe(200);
        const [log] = await db.select().from(activityLog).where(and(
          eq(activityLog.entityId, id), eq(activityLog.action, "issue.owner_ask_released")));
        expect(log).toMatchObject({ actorType: "user", actorId: owner, agentId: null });
        const [note] = await db.select().from(issueComments).where(eq(issueComments.issueId, id));
        expect(note).toMatchObject({ authorUserId: owner, authorAgentId: null });
      }
    });

    it("withdraw refuses a reason too short to say what was seen", async () => {
      const id = await ask();
      const res = await request(app(agent())).post(`/api/issues/${id}/owner-ask/release`).send({ action: "withdraw", reason: "done already" });
      expect(res.status).toBe(409);
      expect((await row(id)).status).toBe("todo");
    });

    it("reroute hands a routine step to an agent and keeps the hand-over label", async () => {
      const id = await ask({ description: "**Do this:** run the nightly disk check\n\n**Why you:** routine" });
      const res = await request(app(agent())).post(`/api/issues/${id}/owner-ask/release`)
        .send({ action: "reroute", reason: "nightly disk check", toAgentId: agentB, handOverLabelId: handLabel });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const after = await row(id);
      expect(after).toMatchObject({ status: "todo", assigneeUserId: null, assigneeAgentId: agentB });
      const names = (await db.select({ name: labels.name }).from(issueLabels)
        .innerJoin(labels, eq(labels.id, issueLabels.labelId))
        .where(eq(issueLabels.issueId, id))).map((l) => l.name).sort();
      expect(names).toEqual(["hand-over"]);             // the step is no longer an ask, so owner-ask goes
    });

    it("reroute refuses an ask that names a kind, so it stays with the owner", async () => {
      const id = await ask({ description: "**Do this:** publish the post\n\n**Kind:** publish" });
      const res = await request(app(agent())).post(`/api/issues/${id}/owner-ask/release`)
        .send({ action: "reroute", reason: "routine", toAgentId: agentB });
      expect(res.status).toBe(409);
      expect((await row(id)).assigneeUserId).toBe(owner);
    });

    it("release refuses a task that is not an ask for the owner", async () => {
      const id = await ask({ owner: null, labelled: false });
      const res = await request(app(agent())).post(`/api/issues/${id}/owner-ask/release`).send({ action: "withdraw", reason: "not an ask at all here" });
      expect(res.status).toBe(409);
    });

    it("release rejects fields outside its schema", async () => {
      const id = await ask();
      const res = await request(app(agent())).post(`/api/issues/${id}/owner-ask/release`)
        .send({ action: "withdraw", reason: "the login ran at 09:00 on jifan", status: "done" });
      expect(res.status).toBe(400);
      expect((await row(id)).status).toBe("todo");
    });
  });
});
