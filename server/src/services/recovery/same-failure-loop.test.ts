// automax patch (AUT-491): the pure rule (replays AUT-409's shape: 147 failed runs, one error text, one cancelled
// run in the history), the quota-refusal brake rule, and the DB path (sameFailureLoopForIssue and
// transientRetryWithinTaskCap against embedded Postgres). Not covered here: the restore block in
// execution-recovery-resolution.ts, which its own suite exercises.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agents, companies, createDb, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../../__tests__/helpers/embedded-postgres.js";
import { classifyAutomaticRunOutcome, type AutomaticRunOutcomeRules } from "./automatic-run-brake.js";
import { transientRetryWithinTaskCap } from "./task-automatic-attempts.js";
import { SAME_FAILURE_STOP_RUNS, sameFailureLoop, sameFailureLoopForIssue, type SameFailureRun } from "./same-failure-loop.js";

const CREDITS = "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.";
const failed = (error = CREDITS): SameFailureRun => ({ status: "failed", errorCode: "adapter_failed", error });
const succeeded: SameFailureRun = { status: "succeeded", errorCode: null, error: null };
const cancelled: SameFailureRun = { status: "cancelled", errorCode: "provider_limit_wait", error: null };

// Runs newest first, as the DB returns them. Returns how many runs had finished when the loop stopped.
function replay(runs: SameFailureRun[]) {
  for (let n = 1; n <= runs.length; n++) {
    if (sameFailureLoop(runs.slice(0, n))) return n;
  }
  return null;
}

describe("sameFailureLoop", () => {
  it("stops AUT-409's history after exactly five identical failed runs", () => {
    const history = Array.from({ length: 147 }, () => failed());
    expect(replay(history)).toBe(SAME_FAILURE_STOP_RUNS);
    expect(sameFailureLoop(history.slice(0, 5))).toEqual({ errorCode: "adapter_failed", error: CREDITS });
  });

  it("stops AUT-409's history even with one cancelled run in it (the newest-five window skips it)", () => {
    const history = [cancelled, ...Array.from({ length: 147 }, () => failed())];
    expect(sameFailureLoop(history)).toEqual({ errorCode: "adapter_failed", error: CREDITS });
  });

  it("queued, running and scheduled-retry runs are skipped, not counted and not breaking", () => {
    const neutral = (status: string): SameFailureRun => ({ status, errorCode: null, error: null });
    expect(sameFailureLoop([failed(), neutral("queued"), failed(), neutral("running"), failed(), neutral("scheduled_retry"),
      failed(), failed(), failed()])).toEqual({ errorCode: "adapter_failed", error: CREDITS });
  });

  it("does not stop on four identical runs", () => {
    expect(sameFailureLoop(Array.from({ length: 4 }, () => failed()))).toBeNull();
  });

  it("one different error in between resets the count", () => {
    const history = [...Array.from({ length: 4 }, () => failed()), failed("Adapter timed out"), ...Array.from({ length: 4 }, () => failed())];
    expect(replay(history)).toBeNull();
    expect(sameFailureLoop(history)).toBeNull();
  });

  it("a successful run in the newest five breaks the streak", () => {
    expect(sameFailureLoop([failed(), failed(), failed(), failed(), succeeded, failed()])).toBeNull();
    expect(sameFailureLoop([succeeded, ...Array.from({ length: 5 }, () => failed())])).toBeNull();
  });

  it("a timed-out or interrupted run in the newest five breaks the streak", () => {
    expect(sameFailureLoop([{ ...failed(), status: "timed_out" }, ...Array.from({ length: 5 }, () => failed())])).toBeNull();
    expect(sameFailureLoop([failed(), failed(), failed(), failed(), { ...failed(), status: "interrupted" }])).toBeNull();
  });

  it("the same failure with a run id or a timestamp in its text still counts as one loop (AUT-515 F6)", () => {
    const withIds = (n: number) => failed(`Run 7c9e6679-7425-40de-944b-e07fc1f90ae${n} failed at 2026-12-28T1${n}:04:05.123Z, token 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b`);
    expect(sameFailureLoop(Array.from({ length: 5 }, (_, i) => withIds(i)))).toEqual({
      errorCode: "adapter_failed", error: withIds(0).error ?? "",
    });
    // A different word is a different failure, even with ids on both sides.
    expect(sameFailureLoop([withIds(0), withIds(1), withIds(2), withIds(3), failed("Run 7c9e6679-7425-40de-944b-e07fc1f90ae9 failed hard")])).toBeNull();
    // A different error code is still a different failure.
    expect(sameFailureLoop([withIds(0), withIds(1), withIds(2), withIds(3), { ...withIds(4), errorCode: "other" }])).toBeNull();
  });

  it("a failure with no error code never counts as a loop", () => {
    expect(sameFailureLoop(Array.from({ length: 5 }, () => ({ status: "failed", errorCode: null, error: "x" })))).toBeNull();
  });
});

describe("quota refusals count as failed before starting in the brake", () => {
  const rules: AutomaticRunOutcomeRules = {
    isTransientSetupCode: () => false,
    hasNativePreDispatchFailureRecord: () => false,
    listPersonOriginSourceRunIds: async () => [],
  };
  const facts = (error: string | null) => ({
    status: "failed", errorCode: "adapter_failed", runtimeMode: "legacy", executionStage: "dispatching",
    startedAt: new Date(), hasOutput: false, providerWorkStarted: null, error,
  });

  it("classifies an out-of-credits refusal as failed_before_starting", () => {
    expect(classifyAutomaticRunOutcome(facts(CREDITS), rules)).toBe("failed_before_starting");
  });

  it("leaves other adapter failures healthy", () => {
    expect(classifyAutomaticRunOutcome(facts("Adapter crashed mid-run"), rules)).toBe("healthy");
  });

  it("a usage-limit or quota-exceeded text is a normal failure: the brake only counts the credits refusal", () => {
    expect(classifyAutomaticRunOutcome(facts("You have hit your usage limit"), rules)).toBe("healthy");
    expect(classifyAutomaticRunOutcome(facts("quota exceeded for this key"), rules)).toBe("healthy");
  });
});

// Drives the DB query path: sameFailureLoopForIssue reads heartbeat_runs for one issue, skips neutral statuses in
// SQL, and applies the rule above. Skipped when embedded Postgres is not available.
const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
if (!embeddedPostgresSupport.supported) console.warn("same-failure-loop DB-path tests skipped: embedded Postgres unsupported here");
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

describeEmbeddedPostgres("sameFailureLoopForIssue (DB path)", () => {
  let db!: Db;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  const companyId = randomUUID();
  const agentId = randomUUID();
  const issueId = randomUUID();
  const otherIssueId = randomUUID();
  const base = Date.parse("2026-12-27T12:00:00Z");

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-same-failure-loop-");
    db = createDb(tempDb.connectionString);
    await db.insert(companies).values({
      id: companyId, name: "Paperclip", issuePrefix: `S${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false, defaultResponsibleUserId: "responsible-user",
    });
    await db.insert(agents).values({
      id: agentId, companyId, name: "CodexCoder", role: "engineer", status: "active", adapterType: "codex_local",
      adapterConfig: {}, runtimeConfig: {}, permissions: {},
    });
    await db.insert(issues).values([
      { id: issueId, companyId, title: "AUT-409-shaped task", status: "in_progress", assigneeAgentId: agentId },
      { id: otherIssueId, companyId, title: "Other task", status: "in_progress", assigneeAgentId: agentId },
    ]);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  // Newest first: index 0 is the most recent run (createdAt descends with the index).
  async function insertRuns(forIssue: string, runs: Array<{ status: string; errorCode: string | null; error: string | null }>, startIndex: number) {
    if (runs.length === 0) return;
    await db.insert(heartbeatRuns).values(runs.map((run, i) => ({
      id: randomUUID(), companyId, agentId, invocationSource: "assignment", issueId: forIssue,
      contextSnapshot: { issueId: forIssue }, status: run.status, errorCode: run.errorCode, error: run.error,
      createdAt: new Date(base - (startIndex + i) * 1000), finishedAt: new Date(base - (startIndex + i) * 1000),
    })));
  }

  it("reads the newest five counted runs and stops on AUT-409's shape (one cancelled run in history)", async () => {
    const newestFirst: Array<{ status: string; errorCode: string | null; error: string | null }> = [
      { status: "cancelled", errorCode: "provider_limit_wait", error: null },
      ...Array.from({ length: 147 }, () => ({ status: "failed", errorCode: "adapter_failed", error: CREDITS })),
    ];
    await insertRuns(issueId, newestFirst, 0);
    expect(await sameFailureLoopForIssue(db, companyId, issueId)).toEqual({ errorCode: "adapter_failed", error: CREDITS });
  });

  it("does not stop when the newest counted run succeeded", async () => {
    const otherCompany = randomUUID();
    const otherAgent = randomUUID();
    const freshIssue = randomUUID();
    await db.insert(companies).values({ id: otherCompany, name: "Other", issuePrefix: `O${otherCompany.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false, defaultResponsibleUserId: "responsible-user" });
    await db.insert(agents).values({ id: otherAgent, companyId: otherCompany, name: "Coder", role: "engineer", status: "active",
      adapterType: "codex_local", adapterConfig: {}, runtimeConfig: {}, permissions: {} });
    await db.insert(issues).values({ id: freshIssue, companyId: otherCompany, title: "Recovered task", status: "in_progress", assigneeAgentId: otherAgent });
    await db.insert(heartbeatRuns).values([
      { companyId: otherCompany, agentId: otherAgent, invocationSource: "assignment", issueId: freshIssue, contextSnapshot: { issueId: freshIssue },
        status: "succeeded", createdAt: new Date(base), finishedAt: new Date(base) },
      ...Array.from({ length: 5 }, (_, i) => ({ companyId: otherCompany, agentId: otherAgent, invocationSource: "assignment", issueId: freshIssue,
        contextSnapshot: { issueId: freshIssue }, status: "failed", errorCode: "adapter_failed", error: CREDITS,
        createdAt: new Date(base - (i + 1) * 1000), finishedAt: new Date(base - (i + 1) * 1000) })),
    ]);
    expect(await sameFailureLoopForIssue(db, otherCompany, freshIssue)).toBeNull();
  });

  it("transient retry is refused for AUT-409's shape and allowed for a task with no history", async () => {
    expect(await transientRetryWithinTaskCap(db, companyId, issueId, new Date(base))).toBe(false);
    expect(await transientRetryWithinTaskCap(db, companyId, randomUUID(), new Date(base))).toBe(true);
  });

  it("does not count runs of another issue", async () => {
    // otherIssueId has five identical failures; issueId has none of its own beyond the AUT-409 history above,
    // so a query scoped to a third issue must see nothing.
    await insertRuns(otherIssueId, Array.from({ length: 5 }, () => ({ status: "failed", errorCode: "adapter_failed", error: CREDITS })), 0);
    expect(await sameFailureLoopForIssue(db, companyId, randomUUID())).toBeNull();
    expect(await sameFailureLoopForIssue(db, companyId, otherIssueId)).toEqual({ errorCode: "adapter_failed", error: CREDITS });
  });
});
