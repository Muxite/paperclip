// automax: edge cases of holding recovery wakes while an agent's plan quota is locked out (2e42cfd817).
// The main path (stated reset holds, then releases once) lives in __tests__/continuation-delivery-provider-quota.test.ts.
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { agents, heartbeatRuns, issueRecoveryActions, issues } from "@paperclipai/db";
import { deliverReconciledExecutions } from "../services/execution-recovery-resolution.js";
import { CONTINUATION_QUOTA_WAIT_BASE_MS } from "../services/recovery/continuation-delivery-attempt.js";
import { describeIssueRecovery, issueRecoveryFixture } from "../__tests__/issue-recovery.test-fixture.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NO_RESET_429 = "RESOURCE_EXHAUSTED (code 429): Individual quota reached.";

describeIssueRecovery("provider quota hold edge cases (automax)", () => {
  const state = issueRecoveryFixture();
  afterEach(() => { vi.useRealTimers(); });

  async function seed(error: string, finishedAt: Date, resultJson: Record<string, unknown> | null = null) {
    const f = await state.fixture();
    const db = state.db;
    const [task] = await db.insert(issues).values({ companyId: f.companyId, title: "Review the reel", status: "in_progress",
      assigneeAgentId: f.agentId }).returning();
    const [source] = await db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: f.agentId, status: "failed",
      errorCode: "adapter_failed", error, resultJson, startedAt: new Date(finishedAt.getTime() - 10_000), finishedAt,
      contextSnapshot: { issueId: task!.id } }).returning();
    const [action] = await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: task!.id,
      kind: "active_run_watchdog", status: "resolved", outcome: "restored", resolvedAt: finishedAt, ownerType: "system",
      returnOwnerAgentId: f.agentId, cause: "legacy_execution_requires_reconciliation", fingerprint: `legacy-execution:${source!.id}`,
      nextAction: "Continue the task.", attemptCount: 1,
      evidence: { runId: source!.id, originalFailureCode: "adapter_failed", continuationDelivery: "pending",
        executionReconciliation: { runId: source!.id, providerStopped: true, providerStopProof: "writer_ended",
          actionOutcome: "mixed", outcomeEvidence: "The run stopped; the continuation starts from the last saved work.",
          actorId: "fresh-continuation", recordedAt: finishedAt.toISOString() } } }).returning();
    return { ...f, taskId: task!.id, actionId: action!.id };
  }

  const wakeInto = (companyId: string) => vi.fn(async (agentId: string, opts: { contextSnapshot?: Record<string, unknown> }) => {
    const [r] = await state.db.insert(heartbeatRuns).values({ companyId, agentId, invocationSource: "automation",
      triggerDetail: "system", status: "queued", contextSnapshot: opts?.contextSnapshot ?? {} }).returning();
    return r!;
  });
  const evidence = async (id: string) =>
    (await state.db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.id, id)))[0]!.evidence;

  it("releases an unstated-reset hold after the first backoff step", async () => {
    const failedAt = new Date("2026-12-10T10:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(failedAt.getTime() + MINUTE));
    const f = await seed(NO_RESET_429, failedAt);
    const wake = wakeInto(f.companyId);
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).not.toHaveBeenCalled();
    expect(await evidence(f.actionId)).toMatchObject({ continuationDeliveryQuotaHold: true,
      continuationDeliveryRetryAt: new Date(failedAt.getTime() + CONTINUATION_QUOTA_WAIT_BASE_MS).toISOString() });

    vi.setSystemTime(new Date(failedAt.getTime() + CONTINUATION_QUOTA_WAIT_BASE_MS + MINUTE));
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).toHaveBeenCalledTimes(1);
  }, 600_000);

  it("does not hold when a newer run of the agent succeeded (quota came back)", async () => {
    const failedAt = new Date(Date.now() - 10 * MINUTE);
    const f = await seed(NO_RESET_429.replace(".", ". Resets in 90h."), failedAt);
    await state.db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: f.agentId, status: "succeeded",
      startedAt: new Date(Date.now() - 3 * MINUTE), finishedAt: new Date(Date.now() - 2 * MINUTE), contextSnapshot: {} });
    const wake = wakeInto(f.companyId);
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(await evidence(f.actionId)).not.toHaveProperty("continuationDeliveryQuotaHold");
  }, 600_000);

  it("does not hold when the adapter's stated retryNotBefore has passed", async () => {
    const failedAt = new Date(Date.now() - 2 * HOUR);
    const f = await seed(NO_RESET_429, failedAt, { retryNotBefore: new Date(Date.now() - HOUR).toISOString() });
    const wake = wakeInto(f.companyId);
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).toHaveBeenCalledTimes(1);
  }, 600_000);

  it("does not hold one agent for another agent's quota lockout", async () => {
    const failedAt = new Date(Date.now() - 2 * MINUTE);
    const f = await seed("process exited 143 after a finished result", failedAt);
    const [other] = await state.db.insert(agents).values({ companyId: f.companyId, name: "Locked out", role: "engineer",
      status: "idle", adapterType: "process", adapterConfig: {}, runtimeConfig: {} }).returning();
    await state.db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: other!.id, status: "failed",
      errorCode: "provider_quota", error: "Resets in 80h", startedAt: new Date(Date.now() - MINUTE), finishedAt: new Date(),
      contextSnapshot: {} });
    const wake = wakeInto(f.companyId);
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake.mock.calls[0]![0]).toBe(f.agentId);
  }, 600_000);
});
