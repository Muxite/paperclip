// automax: a wake for the addressee of a still-pending interaction (a confirmation a worker asks of its manager)
// survives the queued-run ownership gate, and only that wake does (896d6dcc77).
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agents, companies, createDb, heartbeatRuns, issueThreadInteractions, issues } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../__tests__/helpers/embedded-postgres.js";
import { createPostgresRunDispatchAdapter } from "../modules/run-dispatch/adapters/postgres.js";

const support = await getEmbeddedPostgresTestSupport();
const describeDb = support.supported ? describe : describe.skip;

describeDb("pending interaction addressee wake past the ownership gate (automax)", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db!: ReturnType<typeof createDb>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-ax-interaction-wake-");
    db = createDb(tempDb.connectionString);
  }, 60_000);
  afterAll(async () => {
    await db?.$client.end({ timeout: 1 });
    await tempDb?.cleanup();
  });

  async function seed(opts: { issueStatus?: string; interactionStatus?: string; addressee?: "manager" | "worker" | "none";
    otherIssue?: boolean } = {}) {
    const companyId = randomUUID(), workerId = randomUUID(), managerId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Ax", issuePrefix: `A${companyId.slice(0, 5).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false });
    for (const [id, name] of [[workerId, "Maker"], [managerId, "Lead"]] as const) {
      await db.insert(agents).values({ id, companyId, name, role: "engineer", status: "active", adapterType: "codex_local",
        adapterConfig: {}, runtimeConfig: { heartbeat: { wakeOnDemand: true, maxConcurrentRuns: 1 } }, permissions: {} });
    }
    const issueId = randomUUID(), otherIssueId = randomUUID();
    await db.insert(issues).values([
      { id: issueId, companyId, title: "Ship the reel", status: opts.issueStatus ?? "in_progress", assigneeAgentId: workerId },
      { id: otherIssueId, companyId, title: "Other", status: "in_progress", assigneeAgentId: workerId },
    ]);
    const addressee = opts.addressee ?? "manager";
    const [interaction] = await db.insert(issueThreadInteractions).values({
      companyId, issueId: opts.otherIssue ? otherIssueId : issueId, kind: "request_confirmation",
      status: opts.interactionStatus ?? "pending", createdByAgentId: workerId,
      addresseeAgentId: addressee === "manager" ? managerId : addressee === "worker" ? workerId : null,
      payload: { version: 1, prompt: "Post it?" } as never,
    }).returning();
    return { companyId, workerId, managerId, issueId, interactionId: interaction!.id };
  }

  async function queueManagerWake(s: Awaited<ReturnType<typeof seed>>, context: Record<string, unknown> = {}) {
    const runId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: runId, companyId: s.companyId, agentId: s.managerId,
      invocationSource: "automation", triggerDetail: "system", status: "queued",
      contextSnapshot: { issueId: s.issueId, taskId: s.issueId, interactionId: s.interactionId,
        interactionKind: "request_confirmation", wakeReason: "interaction_pending", source: "issue.interaction.created",
        ...context } });
    const outcome = await createPostgresRunDispatchAdapter(db).cancelStaleQueuedRun({
      runId, companyId: s.companyId, expectedStatus: "queued", now: new Date() });
    const [row] = await db.select({ status: heartbeatRuns.status }).from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
    return { outcome, status: row!.status };
  }

  it("keeps the manager's wake for a confirmation the worker asked of it", async () => {
    const r = await queueManagerWake(await seed());
    expect(r.outcome).toEqual({ outcome: "not_stale" });
    expect(r.status).toBe("queued");
  });

  it.each(["accepted", "rejected", "expired"])("cancels it once the interaction is %s", async interactionStatus => {
    const r = await queueManagerWake(await seed({ interactionStatus }));
    expect(r.outcome).toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
    expect(r.status).toBe("cancelled");
  });

  it("cancels a wake for an agent the interaction is not addressed to", async () => {
    expect((await queueManagerWake(await seed({ addressee: "worker" }))).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
    expect((await queueManagerWake(await seed({ addressee: "none" }))).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
  });

  it("cancels a wake naming an interaction on a different task", async () => {
    expect((await queueManagerWake(await seed({ otherIssue: true }))).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
  });

  it("cancels a wake with a missing or malformed interaction id without erroring", async () => {
    const s = await seed();
    expect((await queueManagerWake(s, { interactionId: "not-a-uuid" })).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
    expect((await queueManagerWake(s, { interactionId: null })).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
  });

  it("only applies to interaction_pending wakes", async () => {
    expect((await queueManagerWake(await seed(), { wakeReason: "issue_commented" })).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_assignee_changed" });
  });

  it("still cancels it when the task is already done", async () => {
    expect((await queueManagerWake(await seed({ issueStatus: "done" }))).outcome)
      .toMatchObject({ outcome: "cancelled", errorCode: "issue_terminal_status" });
  });
});
