// automax: the host-wide cap on local agent runs (AUTOMAX_MAX_LOCAL_RUNS), through the real slot admission.
import { afterEach, expect, it } from "vitest";
import { agents, heartbeatRuns } from "@paperclipai/db";
import { AgentRunSlotsFull, assertAgentRunSlotFree } from "../services/heartbeat/run-slot-admission.js";
import { automaxLocalHost, automaxMaxLocalRuns } from "./host-run-cap.js";
import { describeIssueRecovery, issueRecoveryFixture } from "../__tests__/issue-recovery.test-fixture.js";

describeIssueRecovery("automax host run cap", () => {
  const state = issueRecoveryFixture();
  const saved = { cap: process.env.AUTOMAX_MAX_LOCAL_RUNS, host: process.env.AUTOMAX_HOST };
  afterEach(() => {
    for (const [k, v] of [["AUTOMAX_MAX_LOCAL_RUNS", saved.cap], ["AUTOMAX_HOST", saved.host]] as const)
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  async function agent(companyId: string, name: string, adapterType: string, machine?: string) {
    const [a] = await state.db.insert(agents).values({ companyId, name, role: "engineer", status: "idle", adapterType,
      adapterConfig: machine ? { env: { AUTOMAX_MACHINE: { type: "plain", value: machine } } } : {},
      runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true, maxConcurrentRuns: 5 } } }).returning();
    return a!.id;
  }
  async function run(companyId: string, agentId: string, status: string) {
    const [r] = await state.db.insert(heartbeatRuns).values({ companyId, agentId, status, invocationSource: "assignment",
      contextSnapshot: {} }).returning();
    return r!;
  }

  it("parses the cap and host", () => {
    expect(automaxMaxLocalRuns({})).toBeNull();
    expect(automaxMaxLocalRuns({ AUTOMAX_MAX_LOCAL_RUNS: "0" })).toBeNull();
    expect(automaxMaxLocalRuns({ AUTOMAX_MAX_LOCAL_RUNS: "x" })).toBeNull();
    expect(automaxMaxLocalRuns({ AUTOMAX_MAX_LOCAL_RUNS: "3" })).toBe(3);
    expect(automaxLocalHost({ AUTOMAX_HOST: "Jifan.tail.ts.net" })).toBe("jifan");
  });

  it("holds a local run once the host is full, counting only runs that execute here", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    const maker = await agent(companyId, "maker", "claude_local");
    const reviewer = await agent(companyId, "reviewer", "agy_local");
    const lite = await agent(companyId, "intern", "lite_local");
    const remote = await agent(companyId, "nb@satay", "claude_local", "satay");
    const here = await agent(companyId, "explicit@jifan", "codex_local", "jifan");
    await run(companyId, reviewer, "running");
    await run(companyId, lite, "running");      // API-only: not counted
    await run(companyId, remote, "running");    // runs on satay: not counted
    await run(companyId, maker, "queued");      // queued: not counted
    const claiming = await run(companyId, maker, "queued");

    delete process.env.AUTOMAX_MAX_LOCAL_RUNS;  // off: no host cap
    await expect(assertAgentRunSlotFree(state.db, claiming)).resolves.toBeUndefined();

    process.env.AUTOMAX_MAX_LOCAL_RUNS = "2";   // 1 local running < 2
    await expect(assertAgentRunSlotFree(state.db, claiming)).resolves.toBeUndefined();

    await run(companyId, here, "running");      // explicit local machine counts: 2 running
    await expect(assertAgentRunSlotFree(state.db, claiming)).rejects.toBeInstanceOf(AgentRunSlotsFull);

    // an API-only or remote agent is never held by the host cap
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, lite, "queued"))).resolves.toBeUndefined();
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, remote, "queued"))).resolves.toBeUndefined();
  }, 600_000);

  it("does not count the run a retry replaces", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "1";
    const maker = await agent(companyId, "maker", "claude_local");
    const old = await run(companyId, maker, "running");
    const [retry] = await state.db.insert(heartbeatRuns).values({ companyId, agentId: maker, status: "queued",
      invocationSource: "automation", retryOfRunId: old.id, contextSnapshot: {} }).returning();
    await expect(assertAgentRunSlotFree(state.db, retry!)).resolves.toBeUndefined();
  }, 600_000);
});
