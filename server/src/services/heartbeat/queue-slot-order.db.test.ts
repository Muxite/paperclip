// automax (AUT-755): the host cap offers a free slot to the most urgent agent, through the real queue path.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agentWakeupRequests, agents, companies, createDb, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS, heartbeatRuns, issues, type Db } from "@paperclipai/db";
import { eq, sql } from "drizzle-orm";
import { resolveExternalTestDatabaseUrl } from "../../__tests__/helpers/external-test-database.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "../../__tests__/helpers/embedded-postgres.js";
import { createHeartbeatQueueTestDependencies as callbacks } from "../../__tests__/helpers/heartbeat-queue.js";
import { createHeartbeatQueue } from "./queue.js";

const external = resolveExternalTestDatabaseUrl("PAPERCLIP_QUEUE_TEST_DATABASE_URL");
const support = external ? { supported: true, reason: undefined } : await getEmbeddedPostgresTestSupport();
if (!support.supported) console.warn(`Skipping queue slot-order database tests: ${support.reason}`);

const HOUR = 60 * 60_000;
const saved = { cap: process.env.AUTOMAX_MAX_LOCAL_RUNS, host: process.env.AUTOMAX_HOST, reserved: process.env.AUTOMAX_RESERVED_LOCAL_RUNS, mem: process.env.AUTOMAX_MEM_ADMISSION };

describe.skipIf(!support.supported)("heartbeat queue: host slot offered in urgency order (AUT-755)", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | undefined;
  let db: Db;

  beforeAll(async () => {
    if (!external) database = await startEmbeddedPostgresTestDatabase("paperclip-queue-slot-order");
    db = createDb(external ?? database!.connectionString, { maxConnections: 4 });
  }, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await db?.$client.end();
    await database?.cleanup();
  });

  beforeEach(async () => {
    await db.execute(sql`truncate table companies restart identity cascade`);
    process.env.AUTOMAX_HOST = "jifan";
    process.env.AUTOMAX_MEM_ADMISSION = "0"; // fixed cap (AUT-1497)
    process.env.AUTOMAX_RESERVED_LOCAL_RUNS = "0"; // these cases are the plain cap; the reserved slot has its own rules
  });

  afterEach(() => {
    for (const [key, value] of [["AUTOMAX_MAX_LOCAL_RUNS", saved.cap], ["AUTOMAX_HOST", saved.host],
      ["AUTOMAX_RESERVED_LOCAL_RUNS", saved.reserved], ["AUTOMAX_MEM_ADMISSION", saved.mem]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  async function newCompany() {
    const [company] = await db.insert(companies).values({ name: "Slot order", issuePrefix: "SO" }).returning();
    return company!;
  }

  /** A local process agent (counts against the host cap) with its own slot limit. */
  async function newAgent(companyId: string, name: string, maxConcurrentRuns = 1) {
    const [agent] = await db.insert(agents).values({ companyId, name, role: "engineer", status: "idle",
      adapterType: "claude_local", adapterConfig: {}, runtimeConfig: { heartbeat: { maxConcurrentRuns } } }).returning();
    return agent!;
  }

  /** A run for a new task at `priority`. `status` "running" takes a slot; "queued" waits from `createdAt`. */
  async function newRun(companyId: string, agentId: string, options: {
    status: "running" | "queued" | "succeeded"; priority?: "critical" | "high" | "medium" | "low"; createdAt?: Date;
  }) {
    const [issue] = await db.insert(issues).values({ companyId, title: `Task for ${agentId.slice(0, 8)}`, status: "todo",
      priority: options.priority ?? "medium", assigneeAgentId: agentId }).returning();
    const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId, source: "assignment", status: "claimed",
      claimedAt: new Date() }).returning();
    const [run] = await db.insert(heartbeatRuns).values({ companyId, agentId, status: options.status, invocationSource: "assignment",
      wakeupRequestId: wake!.id, responsibleUserId: "queue-test-user", contextSnapshot: { issueId: issue!.id },
      createdAt: options.createdAt ?? new Date(), startedAt: options.status === "queued" ? null : new Date(),
      finishedAt: options.status === "succeeded" ? new Date() : null }).returning();
    return { run: run!, issue: issue! };
  }

  async function statusOf(runId: string) {
    const [row] = await db.select({ status: heartbeatRuns.status }).from(heartbeatRuns).where(eq(heartbeatRuns.id, runId));
    return row?.status;
  }

  /** The queue on the real path, with the agents resolvable by id. */
  function queueFor(agentRows: Array<typeof agents.$inferSelect>) {
    const byId = new Map(agentRows.map(agent => [agent.id, agent]));
    const deps = callbacks(db);
    deps.getAgent.mockImplementation(async (id) => {
      const agent = byId.get(id);
      if (!agent) throw new Error(`Unexpected agent lookup: ${id}`);
      return agent;
    });
    return { queue: createHeartbeatQueue(db, deps), deps };
  }

  it("a critical run on agent B starts before a medium run on agent A when A's run ends", async () => {
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "1";
    const company = await newCompany();
    const a = await newAgent(company.id, "agent-a");
    const b = await newAgent(company.id, "agent-b");
    const endingRun = await newRun(company.id, a.id, { status: "running" });
    const mediumA = await newRun(company.id, a.id, { status: "queued", priority: "medium", createdAt: new Date(Date.now() - 60_000) });
    const criticalB = await newRun(company.id, b.id, { status: "queued", priority: "critical", createdAt: new Date(Date.now() - 30_000) });
    await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, endingRun.run.id));

    const { queue } = queueFor([a, b]);
    await queue.startNextQueuedRunForAgent(a.id); // what A's run end calls

    expect(await statusOf(criticalB.run.id)).toBe("running");
    expect(await statusOf(mediumA.run.id)).toBe("queued");
  });

  it("a low run that has waited an hour goes before a fresh high run on another agent", async () => {
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "1";
    const company = await newCompany();
    const finished = await newAgent(company.id, "agent-finished");
    const lowAged = await newAgent(company.id, "agent-low");
    const highFresh = await newAgent(company.id, "agent-high");
    await newRun(company.id, finished.id, { status: "succeeded" });
    const low = await newRun(company.id, lowAged.id, { status: "queued", priority: "low", createdAt: new Date(Date.now() - 2.5 * HOUR) });
    const high = await newRun(company.id, highFresh.id, { status: "queued", priority: "high", createdAt: new Date() });

    const { queue } = queueFor([finished, lowAged, highFresh]);
    await queue.startNextQueuedRunForAgent(finished.id);

    expect(await statusOf(low.run.id)).toBe("running");
    expect(await statusOf(high.run.id)).toBe("queued");
  });

  it("a low run that has waited only 1.5 hours does not yet beat a fresh high run", async () => {
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "1";
    const company = await newCompany();
    const finished = await newAgent(company.id, "agent-finished");
    const lowYoung = await newAgent(company.id, "agent-low");
    const highFresh = await newAgent(company.id, "agent-high");
    await newRun(company.id, finished.id, { status: "succeeded" });
    const low = await newRun(company.id, lowYoung.id, { status: "queued", priority: "low", createdAt: new Date(Date.now() - 1.5 * HOUR) });
    const high = await newRun(company.id, highFresh.id, { status: "queued", priority: "high", createdAt: new Date() });

    const { queue } = queueFor([finished, lowYoung, highFresh]);
    await queue.startNextQueuedRunForAgent(finished.id);

    expect(await statusOf(high.run.id)).toBe("running");
    expect(await statusOf(low.run.id)).toBe("queued");
  });

  it("a critical run that cannot start (its agent is at its own limit) does not leave the slot empty", async () => {
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "2";
    const company = await newCompany();
    const a = await newAgent(company.id, "agent-at-limit", 1);
    const b = await newAgent(company.id, "agent-medium", 1);
    const finished = await newAgent(company.id, "agent-finished", 1);
    await newRun(company.id, a.id, { status: "running" });                       // A holds its one slot
    const endingRun = await newRun(company.id, finished.id, { status: "running" });
    const criticalA = await newRun(company.id, a.id, { status: "queued", priority: "critical", createdAt: new Date(Date.now() - 60_000) });
    const mediumB = await newRun(company.id, b.id, { status: "queued", priority: "medium", createdAt: new Date(Date.now() - 30_000) });
    await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, endingRun.run.id));

    const { queue } = queueFor([a, b, finished]);
    await queue.startNextQueuedRunForAgent(finished.id);

    expect(await statusOf(mediumB.run.id)).toBe("running");
    expect(await statusOf(criticalA.run.id)).toBe("queued");
  });

  it("one-slot agent A with a queue: idle agent B with an older run starts when A's run ends (AUT-712 case)", async () => {
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "1";
    const company = await newCompany();
    const a = await newAgent(company.id, "forge-builder", 1);
    const b = await newAgent(company.id, "automax-reviewer", 1);
    const endingRun = await newRun(company.id, a.id, { status: "running" });
    const newerA = await newRun(company.id, a.id, { status: "queued", priority: "medium", createdAt: new Date(Date.now() - 5 * 60_000) });
    const olderB = await newRun(company.id, b.id, { status: "queued", priority: "medium", createdAt: new Date(Date.now() - HOUR) });
    await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, endingRun.run.id));

    const { queue } = queueFor([a, b]);
    await queue.startNextQueuedRunForAgent(a.id);

    expect(await statusOf(olderB.run.id)).toBe("running");
    expect(await statusOf(newerA.run.id)).toBe("queued");
  });

  it("the drain offers the slot in urgency order, not in query order", async () => {
    process.env.AUTOMAX_MAX_LOCAL_RUNS = "1";
    const company = await newCompany();
    const a = await newAgent(company.id, "agent-medium-first");
    const b = await newAgent(company.id, "agent-critical-later");
    const mediumA = await newRun(company.id, a.id, { status: "queued", priority: "medium", createdAt: new Date(Date.now() - 60_000) });
    const criticalB = await newRun(company.id, b.id, { status: "queued", priority: "critical", createdAt: new Date(Date.now() - 30_000) });

    const { queue } = queueFor([a, b]);
    await queue.resumeQueuedRunsAfterDrain();

    expect(await statusOf(criticalB.run.id)).toBe("running");
    expect(await statusOf(mediumA.run.id)).toBe("queued");
  });

  it("with the cap off, a run's end starts only its own agent's next run, as upstream", async () => {
    delete process.env.AUTOMAX_MAX_LOCAL_RUNS;
    const company = await newCompany();
    const a = await newAgent(company.id, "agent-a");
    const b = await newAgent(company.id, "agent-b");
    const endingRun = await newRun(company.id, a.id, { status: "running" });
    const mediumA = await newRun(company.id, a.id, { status: "queued", priority: "medium", createdAt: new Date(Date.now() - 60_000) });
    const criticalB = await newRun(company.id, b.id, { status: "queued", priority: "critical", createdAt: new Date(Date.now() - 30_000) });
    await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, endingRun.run.id));

    const { queue } = queueFor([a, b]);
    await queue.startNextQueuedRunForAgent(a.id);

    expect(await statusOf(mediumA.run.id)).toBe("running");
    expect(await statusOf(criticalB.run.id)).toBe("queued");
  });
});
