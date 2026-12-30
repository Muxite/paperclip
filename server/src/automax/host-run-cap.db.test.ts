// automax: the host-wide cap on local agent runs (AUTOMAX_MAX_LOCAL_RUNS), through the real slot admission.
import { afterEach, beforeEach, expect, it } from "vitest";
import { agents, heartbeatRuns } from "@paperclipai/db";
import { AgentRunSlotsFull, assertAgentRunSlotFree } from "../services/heartbeat/run-slot-admission.js";
import { automaxLocalHost, automaxMaxLocalRuns, automaxReservedLocalRuns, setMemAvailReader } from "./host-run-cap.js";
import { describeIssueRecovery, issueRecoveryFixture } from "../__tests__/issue-recovery.test-fixture.js";

describeIssueRecovery("automax host run cap", () => {
  const state = issueRecoveryFixture();
  const saved = { cap: process.env.AUTOMAX_MAX_LOCAL_RUNS, host: process.env.AUTOMAX_HOST, reserved: process.env.AUTOMAX_RESERVED_LOCAL_RUNS, mem: process.env.AUTOMAX_MEM_ADMISSION };
  beforeEach(() => { process.env.AUTOMAX_MEM_ADMISSION = "0"; }); // the fixed cap; memory admission has its own case below
  afterEach(() => {
    setMemAvailReader(null);
    if (saved.mem === undefined) delete process.env.AUTOMAX_MEM_ADMISSION; else process.env.AUTOMAX_MEM_ADMISSION = saved.mem;
    for (const [k, v] of [["AUTOMAX_MAX_LOCAL_RUNS", saved.cap], ["AUTOMAX_HOST", saved.host], ["AUTOMAX_RESERVED_LOCAL_RUNS", saved.reserved]] as const)
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  async function agent(companyId: string, name: string, adapterType: string, machine?: string, role = "engineer") {
    const [a] = await state.db.insert(agents).values({ companyId, name, role, status: "idle", adapterType,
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
    process.env.AUTOMAX_RESERVED_LOCAL_RUNS = "0";  // this case is the plain cap; the reserved slot has its own test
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

  it("reserves a host slot for short lead runs: long jobs stop one slot short of the cap", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "2";   // default reserve: 1
    const builder = await agent(companyId, "builder", "claude_local");
    const lead = await agent(companyId, "lead", "claude_local", undefined, "pm");
    await run(companyId, builder, "running");                       // one long job holds the non-reserved slot
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, builder, "queued")))
      .rejects.toBeInstanceOf(AgentRunSlotsFull);                  // a second long job may not take the reserved slot
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, lead, "queued")))
      .resolves.toBeUndefined();                                    // the lead's short run gets it
    await run(companyId, lead, "running");                          // host now at the cap: 2 of 2
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, lead, "queued")))
      .rejects.toBeInstanceOf(AgentRunSlotsFull);                  // the total cap still holds for leads too
  }, 600_000);

  it("an idle agent's long run does not take the reserved slot (AUT-515 F1, B)", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "2";   // default reserve: 1
    const builder = await agent(companyId, "builder", "claude_local");
    const idle = await agent(companyId, "idle-maker", "claude_local");
    await run(companyId, builder, "running");                       // one long job holds the non-reserved slot
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, builder, "queued")))
      .rejects.toBeInstanceOf(AgentRunSlotsFull);                  // another long job of the same kind still waits
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, idle, "queued")))
      .rejects.toBeInstanceOf(AgentRunSlotsFull);                  // an idle agent's long run waits too; the reserve is for lead runs
  }, 600_000);

  it("a lead run takes the reserved slot even when two idle agents' long runs are queued (AUT-515 F1)", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "2";   // default reserve: 1
    const idleA = await agent(companyId, "idle-a", "claude_local");
    const idleB = await agent(companyId, "idle-b", "claude_local");
    const lead = await agent(companyId, "lead", "claude_local", undefined, "pm");
    await run(companyId, idleA, "running");                         // one long job holds the non-reserved slot
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, idleB, "queued")))
      .rejects.toBeInstanceOf(AgentRunSlotsFull);
    await expect(assertAgentRunSlotFree(state.db, await run(companyId, lead, "queued")))
      .resolves.toBeUndefined();                                    // the lead gets the reserved slot
  }, 600_000);

  it("reserved slot: default 1, never the whole cap", () => {
    expect(automaxReservedLocalRuns(4, {})).toBe(1);
    expect(automaxReservedLocalRuns(4, { AUTOMAX_RESERVED_LOCAL_RUNS: "0" })).toBe(0);
    expect(automaxReservedLocalRuns(4, { AUTOMAX_RESERVED_LOCAL_RUNS: "9" })).toBe(3);
    expect(automaxReservedLocalRuns(1, {})).toBe(0);
    expect(automaxReservedLocalRuns(4, { AUTOMAX_RESERVED_LOCAL_RUNS: "x" })).toBe(1);
  });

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

  it("above the floor, free memory admits more up to the ceiling (AUT-1497)", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    process.env.AUTOMAX_RESERVED_LOCAL_RUNS = "0";
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "2";
    process.env.AUTOMAX_MEM_ADMISSION = "1";
    process.env.AUTOMAX_MAX_LOCAL_RUNS_CEILING = "3";
    const a = await agent(companyId, "a", "claude_local");
    await run(companyId, a, "running"); await run(companyId, a, "running");
    const claiming = await run(companyId, a, "queued");
    setMemAvailReader(() => 5);   // 5 - 10 headroom: short, held at the floor
    await expect(assertAgentRunSlotFree(state.db, claiming)).rejects.toBeInstanceOf(AgentRunSlotsFull);
    setMemAvailReader(() => 20);  // covers 3 + 10
    await expect(assertAgentRunSlotFree(state.db, claiming)).resolves.toBeUndefined();
    await run(companyId, a, "running");
    await expect(assertAgentRunSlotFree(state.db, claiming)).rejects.toBeInstanceOf(AgentRunSlotsFull); // ceiling 3
    delete process.env.AUTOMAX_MAX_LOCAL_RUNS_CEILING;
  }, 600_000);

  it("above the floor the reserved slot stays at the floor: default reservation, 5 long running, 36 GiB, a 6th long run starts (AUT-1497)", async () => {
    const { companyId } = await state.fixture();
    process.env.AUTOMAX_HOST = "jifan";
    delete process.env.AUTOMAX_RESERVED_LOCAL_RUNS;
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "5";
    process.env.AUTOMAX_MEM_ADMISSION = "1";
    const a = await agent(companyId, "a", "claude_local");
    for (let i = 0; i < 5; i++) await run(companyId, await agent(companyId, `r${i}`, "claude_local"), "running");
    const claiming = await run(companyId, a, "queued");
    setMemAvailReader(() => 36);
    await expect(assertAgentRunSlotFree(state.db, claiming)).resolves.toBeUndefined();
    setMemAvailReader(() => 5); // no memory: back to the floor, the 5 long runs hold it
    await expect(assertAgentRunSlotFree(state.db, claiming)).rejects.toBeInstanceOf(AgentRunSlotsFull);
  }, 600_000);
});
