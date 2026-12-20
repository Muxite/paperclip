// automax: stuck-task invariant W1, every deferred wake reaches a terminal state.
// Reproduces the 2026-12-20 loop (a person's message saved during execution recovery, then the task cancelled:
// the interrupt pass re-offered it every 30 s and admission wrote an issue_state_guard_mismatch receipt each time)
// and pins the backstop's rules: grace period, cancel vs dead-letter, and what it must never touch.
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agents, agentWakeupRequests, authUsers, companies, companyMemberships, createDb, issueComments, issues } from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { resolveExternalTestDatabaseUrl } from "./helpers/external-test-database.js";
import { heartbeatService } from "../services/heartbeat.js";
import {
  DEAD_LETTER_PREFIX, DEFAULT_TERMINAL_GRACE_MS, TERMINAL_TASK_SETTLED_REASON, deferredWakeCommentIds,
  settleUnresumableDeferredWakes,
} from "../services/deferred-wake-settlement.js";

vi.setConfig({ testTimeout: 120_000 });
const USER = "settle-user";
const MIN = 60_000;

describe("automax deferred wake settlement", () => {
  let temporary: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | undefined;
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    const external = resolveExternalTestDatabaseUrl("PAPERCLIP_DEFERRED_WAKE_SETTLEMENT_TEST_DATABASE_URL");
    if (!external) temporary = await startEmbeddedPostgresTestDatabase("deferred-wake-settlement-");
    db = createDb(external ?? temporary!.connectionString, { maxConnections: 4, idleTimeoutSeconds: 0, maxLifetimeSeconds: 0 });
    db.$client.options.onnotice = () => {};
  });
  beforeEach(async () => {
    await db.execute(sql`truncate companies cascade`);
  });
  afterAll(async () => { await db?.$client.end({ timeout: 1 }); await temporary?.cleanup(); });

  async function seed(opts: {
    status: "todo" | "done" | "cancelled"; closedMinAgo?: number; commentMinAgo: number; wakeMinAgo: number;
    interrupt?: boolean; idempotencyKey?: string;
  }) {
    const companyId = randomUUID(); const agentId = randomUUID(); const issueId = randomUUID();
    const commentId = randomUUID(); const wakeId = randomUUID();
    const now = Date.now();
    await db.insert(companies).values({ id: companyId, name: "Settle Co",
      issuePrefix: `S${companyId.replace(/-/g, "").slice(0, 5).toUpperCase()}`,
      defaultResponsibleUserId: USER, requireBoardApprovalForNewAgents: false });
    await db.insert(authUsers).values({ id: USER, name: "Owner", email: "owner@example.test",
      createdAt: new Date(), updatedAt: new Date() }).onConflictDoNothing();
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: USER,
      status: "active", membershipRole: "owner" });
    await db.insert(agents).values({ id: agentId, companyId, name: "Worker", role: "engineer", status: "idle",
      adapterType: "codex_local", adapterConfig: {}, runtimeConfig: { heartbeat: { wakeOnDemand: true } }, permissions: {} });
    const closedAt = opts.closedMinAgo === undefined ? null : new Date(now - opts.closedMinAgo * MIN);
    await db.insert(issues).values({ id: issueId, companyId, title: "Optimize the engine", status: opts.status,
      priority: "medium", assigneeAgentId: agentId,
      completedAt: opts.status === "done" ? closedAt : null, cancelledAt: opts.status === "cancelled" ? closedAt : null,
      updatedAt: closedAt ?? new Date(now) });
    await db.insert(issueComments).values({ id: commentId, companyId, issueId, authorUserId: USER, authorType: "user",
      body: "please also profile the decode path", createdAt: new Date(now - opts.commentMinAgo * MIN) });
    const wakeContext = { issueId, taskId: issueId, wakeReason: "issue_commented", wakeCommentIds: [commentId], wakeCommentId: commentId };
    await db.insert(agentWakeupRequests).values({ id: wakeId, companyId, agentId, source: "automation",
      triggerDetail: "system", reason: opts.interrupt ? "issue_execution_deferred" : "issue_commented",
      status: "deferred_issue_execution", requestedByActorType: "user", requestedByActorId: USER,
      idempotencyKey: opts.idempotencyKey ?? null,
      requestedAt: new Date(now - opts.wakeMinAgo * MIN), updatedAt: new Date(now - opts.wakeMinAgo * MIN),
      payload: { issueId, mutation: "comment", commentId,
        executionWait: { reason: "execution_recovery", message: "Waiting for execution recovery. Your message is saved." },
        ...(opts.interrupt ? { queuedCommentInterrupt: { actorId: USER } } : {}),
        _paperclipWakeContext: wakeContext } });
    return { companyId, agentId, issueId, commentId, wakeId };
  }

  async function wake(id: string) {
    return (await db.select().from(agentWakeupRequests).where(eq(agentWakeupRequests.id, id)))[0]!;
  }
  async function guardReceipts(companyId: string) {
    return db.select({ id: agentWakeupRequests.id }).from(agentWakeupRequests).where(and(
      eq(agentWakeupRequests.companyId, companyId), eq(agentWakeupRequests.reason, "issue_state_guard_mismatch")));
  }

  it("reads the coalesced queue and the single source comment", () => {
    expect(deferredWakeCommentIds({ commentId: "c2", _paperclipWakeContext: { wakeCommentIds: ["c1", "c2"] } }))
      .toEqual(["c1", "c2"]);
    expect(deferredWakeCommentIds({})).toEqual([]);
  });

  it("AUT-341 loop: the interrupt pass no longer writes a guard-mismatch receipt per attempt on a cancelled task", async () => {
    // Message saved during recovery, then the person cancelled the task a minute later (the 2026-12-19 shape).
    const s = await seed({ status: "cancelled", closedMinAgo: 1, commentMinAgo: 2, wakeMinAgo: 2, interrupt: true });
    const heartbeat = heartbeatService(db);
    for (let i = 0; i < 3; i++) await heartbeat.resumeQueuedCommentInterrupt(s.companyId, s.wakeId);
    expect(await guardReceipts(s.companyId)).toHaveLength(0);
    // Inside the grace period it stays deferred: nothing else may have had its turn yet.
    expect((await wake(s.wakeId)).status).toBe("deferred_issue_execution");
    expect(await settleUnresumableDeferredWakes(db, { companyId: s.companyId })).toEqual([]);
    // Past the grace period the backstop ends it for good, and a later pass finds nothing to retry.
    const later = new Date(Date.now() + DEFAULT_TERMINAL_GRACE_MS + MIN);
    const settled = await settleUnresumableDeferredWakes(db, { companyId: s.companyId, now: later });
    expect(settled).toEqual([expect.objectContaining({ wakeId: s.wakeId, outcome: "cancelled" })]);
    const row = await wake(s.wakeId);
    expect(row.status).toBe("cancelled");
    expect(row.error).toBe(TERMINAL_TASK_SETTLED_REASON);
    expect(row.finishedAt).not.toBeNull();
    await heartbeat.resumeQueuedCommentInterrupt(s.companyId, s.wakeId);
    expect(await guardReceipts(s.companyId)).toHaveLength(0);
    expect(await settleUnresumableDeferredWakes(db, { companyId: s.companyId, now: later })).toEqual([]);
  });

  it("a person's message posted after a done task closed is dead-lettered, never dropped silently", async () => {
    // The comment-reopens-a-done-task path owns this inside the grace period; if nothing delivered it by then,
    // the row is dead-lettered with the comment ids so the stuck-task sweeper can escalate it.
    const s = await seed({ status: "done", closedMinAgo: 120, commentMinAgo: 90, wakeMinAgo: 90 });
    const settled = await settleUnresumableDeferredWakes(db, { companyId: s.companyId });
    expect(settled).toHaveLength(1);
    expect(settled[0]!.outcome).toBe("dead_letter");
    const row = await wake(s.wakeId);
    expect(row.status).toBe("failed");
    expect(row.error?.startsWith(DEAD_LETTER_PREFIX)).toBe(true);
    expect(row.error).toContain(s.commentId);
  });

  it("leaves a recently closed task to the normal reopen path", async () => {
    const s = await seed({ status: "done", closedMinAgo: 5, commentMinAgo: 2, wakeMinAgo: 60 });
    expect(await settleUnresumableDeferredWakes(db, { companyId: s.companyId })).toEqual([]);
    expect((await wake(s.wakeId)).status).toBe("deferred_issue_execution");
  });

  it("never touches a wake on an open task, a fresh wake, or a chat-inbound receipt", async () => {
    const open = await seed({ status: "todo", commentMinAgo: 600, wakeMinAgo: 600 });
    const fresh = await seed({ status: "cancelled", closedMinAgo: 600, commentMinAgo: 700, wakeMinAgo: 5 });
    const chat = await seed({ status: "cancelled", closedMinAgo: 600, commentMinAgo: 700, wakeMinAgo: 700,
      idempotencyKey: `chat-inbound:${randomUUID()}` });
    expect(await settleUnresumableDeferredWakes(db)).toEqual([]);
    for (const s of [open, fresh, chat]) expect((await wake(s.wakeId)).status).toBe("deferred_issue_execution");
  });

  it("scopes to one request like the receipt worker", async () => {
    const a = await seed({ status: "cancelled", closedMinAgo: 600, commentMinAgo: 700, wakeMinAgo: 700 });
    const b = await seed({ status: "cancelled", closedMinAgo: 600, commentMinAgo: 700, wakeMinAgo: 700 });
    const settled = await settleUnresumableDeferredWakes(db, { requestId: a.wakeId });
    expect(settled.map(row => row.wakeId)).toEqual([a.wakeId]);
    expect((await wake(b.wakeId)).status).toBe("deferred_issue_execution");
  });
});
