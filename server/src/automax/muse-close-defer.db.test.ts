// automax (AUT-515 F2): a Muse worker's own close is recorded on its run and applied when that run ends normally.
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { activityLog, agents, heartbeatRuns, issues } from "@paperclipai/db";
import { applyDeferredMuseClose, applyDeferredMuseClosesOnce, deferMuseClose, type DeferredMuseClose } from "./muse-release.js";
import { describeIssueRecovery, issueRecoveryFixture } from "../__tests__/issue-recovery.test-fixture.js";

describeIssueRecovery("deferred Muse close (AUT-515 F2)", () => {
  const state = issueRecoveryFixture();

  async function setup(runStatus: string) {
    const { companyId } = await state.fixture();
    const [worker] = await state.db.insert(agents).values({ companyId, name: "worker", role: "engineer", status: "idle",
      adapterType: "claude_local", adapterConfig: {},
      runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true, maxConcurrentRuns: 5 } } }).returning();
    const agentId = worker!.id;
    const [issue] = await state.db.insert(issues).values({ companyId, title: "muse task", status: "in_progress",
      priority: "medium", assigneeAgentId: agentId }).returning();
    const [run] = await state.db.insert(heartbeatRuns).values({ companyId, agentId, status: runStatus,
      invocationSource: "assignment", contextSnapshot: { issueId: issue!.id } }).returning();
    return { companyId, agentId, issueId: issue!.id, runId: run!.id };
  }

  const closeOf = (c: { issueId: string; agentId: string }, status = "done"): DeferredMuseClose => ({
    issueId: c.issueId, status, expectedStatus: "in_progress", expectedAssigneeAgentId: c.agentId, requestedAt: "2026-12-28T20:00:00.000Z",
  });

  async function runRow(runId: string) {
    const [row] = await state.db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
    return row!;
  }
  async function issueRow(issueId: string) {
    const [row] = await state.db.select().from(issues).where(eq(issues.id, issueId));
    return row!;
  }
  async function endRun(runId: string, status: string) {
    await state.db.update(heartbeatRuns).set({ status }).where(eq(heartbeatRuns.id, runId));
  }

  it("records the close while the run is running, applies it when the run succeeds, and is a no-op the second time", async () => {
    const c = await setup("running");
    expect(await deferMuseClose(state.db, c.runId, closeOf(c))).toBe(true);
    expect((await issueRow(c.issueId)).status).toBe("in_progress");   // not applied while the run runs
    await endRun(c.runId, "succeeded");
    expect(await applyDeferredMuseClose(state.db, await runRow(c.runId))).toBe(true);
    const issue = await issueRow(c.issueId);
    expect(issue.status).toBe("done");
    expect(issue.completedAt).not.toBeNull();
    expect((await runRow(c.runId)).contextSnapshot).not.toHaveProperty("museDeferredClose");
    expect(await applyDeferredMuseClose(state.db, await runRow(c.runId))).toBe(false);
  });

  it("refuses to record a close once the run has already ended", async () => {
    const c = await setup("succeeded");
    expect(await deferMuseClose(state.db, c.runId, closeOf(c))).toBe(false);
    expect((await runRow(c.runId)).contextSnapshot).not.toHaveProperty("museDeferredClose");
  });

  it("drops the close when the run failed, and clears the deferral", async () => {
    const c = await setup("running");
    await deferMuseClose(state.db, c.runId, closeOf(c));
    await endRun(c.runId, "failed");
    expect(await applyDeferredMuseClose(state.db, await runRow(c.runId))).toBe(false);
    expect((await issueRow(c.issueId)).status).toBe("in_progress");
    expect((await runRow(c.runId)).contextSnapshot).not.toHaveProperty("museDeferredClose");
    const feed = await state.db.select().from(activityLog).where(eq(activityLog.entityId, c.issueId));
    expect(feed.some(row => (row.details as { reason?: string } | null)?.reason === "muse_close_deferred_dropped")).toBe(true);
  });

  it("drops the close when the task changed status in the meantime", async () => {
    const c = await setup("running");
    await deferMuseClose(state.db, c.runId, closeOf(c));
    await endRun(c.runId, "succeeded");
    await state.db.update(issues).set({ status: "in_review" }).where(eq(issues.id, c.issueId));
    expect(await applyDeferredMuseClose(state.db, await runRow(c.runId))).toBe(false);
    expect((await issueRow(c.issueId)).status).toBe("in_review");
  });

  it("drops the close when the task was reassigned in the meantime", async () => {
    const c = await setup("running");
    await deferMuseClose(state.db, c.runId, closeOf(c));
    await endRun(c.runId, "succeeded");
    await state.db.update(issues).set({ assigneeAgentId: null }).where(eq(issues.id, c.issueId));
    expect(await applyDeferredMuseClose(state.db, await runRow(c.runId))).toBe(false);
    expect((await issueRow(c.issueId)).status).toBe("in_progress");
  });

  it("the periodic sweep applies a deferral whose run ended through a writer that skipped the lifecycle hook", async () => {
    const c = await setup("running");
    await deferMuseClose(state.db, c.runId, closeOf(c));
    // Ended by a writer that does not call setRunStatus: the status is set directly.
    await endRun(c.runId, "succeeded");
    expect(await applyDeferredMuseClosesOnce(state.db)).toBe(1);
    expect((await issueRow(c.issueId)).status).toBe("done");
    expect(await applyDeferredMuseClosesOnce(state.db)).toBe(0);
  });
});
