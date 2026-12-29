import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { heartbeatRuns, issueRecoveryActions, issues } from "@paperclipai/db";
import { deliverReconciledExecutions } from "../services/execution-recovery-resolution.js";
import {
  CONTINUATION_QUOTA_WAIT_BASE_MS, CONTINUATION_QUOTA_WAIT_MAX_MS, isProviderQuotaFailure, parseQuotaResetMs, providerQuotaRetryAt,
} from "../services/recovery/continuation-delivery-attempt.js";
import { describeIssueRecovery, issueRecoveryFixture } from "./issue-recovery.test-fixture.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const AGY_429 = 'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your ' +
  'subscription to increase your limits. Resets in 92h31m46s.","status":"RESOURCE_EXHAUSTED","error_code":429}';

const run = (over: Partial<Parameters<typeof isProviderQuotaFailure>[0]> = {}) => ({
  status: "failed", error: AGY_429, errorCode: "adapter_failed", resultJson: null,
  finishedAt: new Date("2026-12-06T17:03:06Z"), createdAt: new Date("2026-12-06T17:02:00Z"), ...over,
});

describe("provider quota lockout", () => {
  it("parses a provider's stated reset", () => {
    expect(parseQuotaResetMs("Resets in 92h31m46s.")).toBe(((92 * 60) + 31) * MINUTE + 46_000);
    expect(parseQuotaResetMs("usage limit, resets in 3h")).toBe(3 * HOUR);
    expect(parseQuotaResetMs("resets in 1d 2h")).toBe(26 * HOUR);
    expect(parseQuotaResetMs("resets in 45 min")).toBe(45 * MINUTE);
    expect(parseQuotaResetMs("process exited 143")).toBeNull();
    expect(parseQuotaResetMs("resets in soon")).toBeNull();
  });

  it("recognises quota failures from any adapter, classified or not", () => {
    expect(isProviderQuotaFailure(run())).toBe(true);
    expect(isProviderQuotaFailure(run({ errorCode: "provider_quota", error: "x" }))).toBe(true);
    expect(isProviderQuotaFailure(run({ error: "x", resultJson: { errorFamily: "provider_quota" } }))).toBe(true);
    expect(isProviderQuotaFailure(run({ error: "exit 143 after result" }))).toBe(false);
    expect(isProviderQuotaFailure(run({ status: "succeeded" }))).toBe(false);
  });

  it("holds until the stated reset, preferring the adapter's retryNotBefore", () => {
    const finishedAt = new Date("2026-12-06T17:03:06Z");
    expect(providerQuotaRetryAt([run({ finishedAt })])!.toISOString())
      .toBe(new Date(finishedAt.getTime() + parseQuotaResetMs(AGY_429)!).toISOString());
    expect(providerQuotaRetryAt([run({ resultJson: { retryNotBefore: "2026-12-07T00:00:00.000Z" } })])!.toISOString())
      .toBe("2026-12-07T00:00:00.000Z");
  });

  it("backs off exponentially per consecutive quota failure when no reset is stated, capped", () => {
    const at = (i: number) => new Date(Date.UTC(2026, 11, 6, 12) - i * HOUR);
    const streak = (n: number) => Array.from({ length: n }, (_, i) => run({ error: "429 rate limit", finishedAt: at(i) }));
    expect(providerQuotaRetryAt(streak(1))!.getTime() - at(0).getTime()).toBe(CONTINUATION_QUOTA_WAIT_BASE_MS);
    expect(providerQuotaRetryAt(streak(3))!.getTime() - at(0).getTime()).toBe(4 * CONTINUATION_QUOTA_WAIT_BASE_MS);
    expect(providerQuotaRetryAt(streak(12))!.getTime() - at(0).getTime()).toBe(CONTINUATION_QUOTA_WAIT_MAX_MS);
    // a success in between ends the streak
    expect(providerQuotaRetryAt([...streak(1), run({ status: "succeeded", error: null }), ...streak(3)])!.getTime()
      - at(0).getTime()).toBe(CONTINUATION_QUOTA_WAIT_BASE_MS);
    expect(providerQuotaRetryAt([run({ status: "succeeded", error: null }), ...streak(3)])).toBeNull();
  });
});

describeIssueRecovery("continuation delivery to an agent locked out by its plan quota", () => {
  const state = issueRecoveryFixture();
  afterEach(() => { vi.useRealTimers(); });

  async function seed(error: string, finishedAt: Date) {
    const f = await state.fixture();
    const db = state.db;
    const [task] = await db.insert(issues).values({ companyId: f.companyId, title: "Review the reel", status: "in_progress",
      assigneeAgentId: f.agentId }).returning();
    const [source] = await db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: f.agentId, status: "failed",
      errorCode: "adapter_failed", error, startedAt: new Date(finishedAt.getTime() - 10_000), finishedAt,
      contextSnapshot: { issueId: task!.id } }).returning();
    const recordedAt = finishedAt.toISOString();
    const [action] = await db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: task!.id,
      kind: "active_run_watchdog", status: "resolved", outcome: "restored", resolvedAt: finishedAt, ownerType: "system",
      returnOwnerAgentId: f.agentId, cause: "legacy_execution_requires_reconciliation", fingerprint: `legacy-execution:${source!.id}`,
      nextAction: "Continue the task.", attemptCount: 1,
      evidence: { runId: source!.id, originalFailureCode: "adapter_failed", continuationDelivery: "pending",
        executionReconciliation: { runId: source!.id, providerStopped: true, providerStopProof: "writer_ended",
          actionOutcome: "mixed", outcomeEvidence: "The run stopped; the continuation starts from the last saved work.",
          actorId: "fresh-continuation", recordedAt } } }).returning();
    return { ...f, taskId: task!.id, actionId: action!.id };
  }

  const queueOnlyWake = () => vi.fn(async (agentId: string, opts: { contextSnapshot?: Record<string, unknown> }) => {
    const [r] = await state.db.insert(heartbeatRuns).values({ companyId: (await state.fixture()).companyId, agentId,
      invocationSource: "automation", triggerDetail: "system", status: "queued", contextSnapshot: opts?.contextSnapshot ?? {} }).returning();
    return r!;
  });
  const evidence = async (id: string) =>
    (await state.db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.id, id)))[0]!.evidence;

  it("does not wake the agent before the stated reset, and wakes it once after", async () => {
    const failedAt = new Date("2026-12-06T17:03:06Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(failedAt.getTime() + MINUTE));
    const f = await seed(AGY_429, failedAt);
    const wake = queueOnlyWake();

    for (const later of [MINUTE, 10 * HOUR, 92 * HOUR]) {
      vi.setSystemTime(new Date(failedAt.getTime() + later));
      await deliverReconciledExecutions(state.db, wake as never);
    }
    expect(wake).not.toHaveBeenCalled();
    expect(await evidence(f.actionId)).toMatchObject({ continuationDelivery: "pending", continuationDeliveryQuotaHold: true,
      continuationDeliveryRetryAt: new Date(failedAt.getTime() + parseQuotaResetMs(AGY_429)!).toISOString() });

    vi.setSystemTime(new Date(failedAt.getTime() + 93 * HOUR));
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake.mock.calls[0]![1]).toMatchObject({ reason: "issue_recovery_action_restored" });
  }, 600_000);

  it("still wakes at once after an ordinary failure", async () => {
    const failedAt = new Date(Date.now() - 2 * MINUTE);
    const f = await seed("process exited 143 after a finished result", failedAt);
    const wake = queueOnlyWake();
    await deliverReconciledExecutions(state.db, wake as never);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(await evidence(f.actionId)).not.toHaveProperty("continuationDeliveryQuotaHold");
  }, 600_000);
});
