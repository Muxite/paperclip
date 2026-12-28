// automax (AUT-770): PATCH /issues/:id refuses done or cancelled while the assignee's Muse run is open, and names the run.
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { hoistModuleGraph } from "./helpers/hoist-module-graph.js";

const issueId = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";
const openRunId = "85164d68-0000-4000-8000-000000000000";

const mockIssueService = vi.hoisted(() => ({
  getById: vi.fn(),
  getByIdForUpdate: vi.fn(),
  assertCheckoutOwner: vi.fn(),
  update: vi.fn(),
  checkout: vi.fn(),
  addComment: vi.fn(),
  getDependencyReadiness: vi.fn(async () => ({ blocked: false })),
  getCurrentScheduledRetry: vi.fn(async () => null),
  findMentionedAgents: vi.fn(async () => []),
  listWakeableBlockedDependents: vi.fn(async () => []),
  getWakeableParentAfterChildCompletion: vi.fn(async () => null),
  getRelationSummaries: vi.fn(async () => ({ outbound: [], inbound: [] })),
}));

// Rows the stub db returns for the open-Muse-run lookup. Empty means no open run.
const openRows = vi.hoisted(() => ({ rows: [] as Array<{ id?: string; runId?: string }> }));

const mockAccessService = vi.hoisted(() => ({
  canUser: vi.fn(),
  decide: vi.fn(async (input: { action: string }) => ({
    allowed: true,
    action: input.action,
    reason: "allow_test",
    explanation: "The fixture actor may write the task.",
  })),
  hasPermission: vi.fn(),
}));

const mockHeartbeatService = vi.hoisted(() => ({
  wakeup: vi.fn(async () => undefined),
  reportRunActivity: vi.fn(async () => undefined),
  getRun: vi.fn(async () => null),
  getActiveRunForAgent: vi.fn(async () => null),
  getQueuedAssignmentRunForIssue: vi.fn(async () => null),
  cancelRun: vi.fn(async () => null),
}));

const mockLogActivity = vi.hoisted(() => vi.fn(async () => undefined));

function registerServiceMocks() {
  vi.doMock("../services/fast-responses.js", () => ({
    enqueueFastResponse: vi.fn(async () => undefined),
  }));
  vi.doMock("../routes/authz.js", async () => vi.importActual("../routes/authz.js"));
  vi.doMock("@paperclipai/shared/telemetry", () => ({
    trackAgentTaskCompleted: vi.fn(),
    trackErrorHandlerCrash: vi.fn(),
  }));
  vi.doMock("../telemetry.js", () => ({
    getTelemetryClient: vi.fn(() => ({ track: vi.fn() })),
  }));
  vi.doMock("../services/access.js", () => ({
    accessService: () => mockAccessService,
  }));
  vi.doMock("../services/activity-log.js", () => ({
    logActivity: mockLogActivity,
  }));
  vi.doMock("../services/execution-workspaces.js", () => ({
    executionWorkspaceService: () => ({
      getById: vi.fn(() => { throw new Error("Task routes must not inspect a workspace"); }),
      getStoredById: vi.fn(async () => null),
      reopenClosedIsolatedExecutionWorkspaceForIssue: vi.fn(),
      clearReopenPendingConsumptionForUnconsumedReopen: vi.fn(async () => ({ cleared: true })),
      refreshReopenPendingConsumption: vi.fn(async () => ({ refreshed: true })),
    }),
    STALE_REOPEN_PENDING_CONSUMPTION_GRACE_MS: 5 * 60 * 1000,
  }));
  vi.doMock("../services/heartbeat.js", () => ({
    heartbeatService: () => mockHeartbeatService,
  }));
  vi.doMock("../services/issues.js", () => ({
    issueService: () => mockIssueService,
  }));
  vi.doMock("../services/projects.js", () => ({
    projectService: () => ({ getById: vi.fn(async () => null) }),
  }));
  vi.doMock("../services/runner-goals.js", () => ({
    runnerGoalService: () => ({ projection: vi.fn(async () => null), act: vi.fn() }),
    RunnerGoalActionError: class RunnerGoalActionError extends Error {},
    RunnerGoalConflictError: class RunnerGoalConflictError extends Error {},
  }));
  vi.doMock("../services/index.js", () => ({
    companyService: () => ({ getById: vi.fn(async () => ({ id: "company-1" })) }),
    accessService: () => mockAccessService,
    agentService: () => ({ getById: vi.fn(async () => null) }),
    companySkillService: () => ({ completeTestRunForIssue: vi.fn(async () => null) }),
    documentAnnotationService: () => ({ remapOpenThreadsForDocument: async () => [] }),
    documentService: () => ({}),
    executionWorkspaceService: () => ({
      getStoredById: vi.fn(async () => null),
      refreshReopenPendingConsumption: vi.fn(async () => ({ refreshed: true })),
    }),
    feedbackService: () => ({
      listIssueVotesForUser: vi.fn(async () => []),
      saveIssueVote: vi.fn(async () => ({ vote: null, consentEnabledNow: false, sharingEnabled: false })),
    }),
    goalService: () => ({
      getDefaultCompanyGoal: vi.fn(async () => null),
      getById: vi.fn(async () => null),
    }),
    heartbeatService: () => mockHeartbeatService,
    instanceSettingsService: () => ({
      get: vi.fn(async () => ({
        id: "instance-settings-1",
        general: { censorUsernameInLogs: false, feedbackDataSharingPreference: "prompt" },
      })),
      listCompanyIds: vi.fn(async () => ["company-1"]),
    }),
    issueApprovalService: () => ({}),
    issueReferenceService: () => ({
      deleteDocumentSource: async () => undefined,
      diffIssueReferenceSummary: () => ({
        addedReferencedIssues: [],
        removedReferencedIssues: [],
        currentReferencedIssues: [],
      }),
      emptySummary: () => ({ outbound: [], inbound: [] }),
      listIssueReferenceSummary: async () => ({ outbound: [], inbound: [] }),
      syncComment: async () => undefined,
      syncDocument: async () => undefined,
      syncIssue: async () => undefined,
    }),
    issueThreadInteractionService: () => ({
      listForIssue: vi.fn(async () => []),
      expireRequestConfirmationsSupersededByComment: vi.fn(async () => []),
      expireStaleRequestConfirmationsForIssueDocument: vi.fn(async () => []),
      expirePendingInteractionsForTerminalIssue: vi.fn(async () => []),
    }),
    issueRecoveryActionService: () => ({
      getActiveForIssue: vi.fn(async () => null),
      listActiveForIssues: vi.fn(async () => new Map()),
    }),
    issueService: () => mockIssueService,
    logActivity: mockLogActivity,
    projectService: () => ({ getById: vi.fn(async () => null) }),
    routineService: () => ({ syncRunStatusForIssue: vi.fn(async () => undefined) }),
    workProductService: () => ({}),
  }));
}

function makeIssue(status = "in_progress") {
  return {
    id: issueId,
    companyId: "company-1",
    status,
    priority: "medium",
    assigneeAgentId: agentId,
    assigneeUserId: null,
    createdByUserId: "local-board",
    identifier: "AUT-770",
    title: "Muse close guard",
    projectId: null,
    executionRunId: null,
    checkoutRunId: null,
    executionWorkspaceId: null,
  };
}

// The stub db answers the open-Muse-run lookups from openRows. Every other select resolves empty.
function stubDb() {
  const rowsResult = (rows: unknown[]) => Object.assign(Promise.resolve(rows), {
    limit: () => Promise.resolve(rows),
    orderBy: () => Promise.resolve(rows),
    for: () => Promise.resolve(rows),
  });
  // openMuseRunForAgent reads open runs from muse_runner_assignments (joined to heartbeat_runs), keyed by runId.
  const select = (_selection: Record<string, unknown> = {}) => ({
    from: (table: unknown) => {
      const name = getTableName(table as never);
      const rows = name === "muse_runner_assignments"
        ? openRows.rows.map(r => ({ runId: r.runId ?? r.id, contextSnapshot: {} }))
        : [];
      const query = { where: () => rowsResult(rows) };
      return { ...query, innerJoin: () => query };
    },
  });
  const update = () => ({ set: () => ({ where: async () => undefined }) });
  return {
    select,
    update,
    transaction: async (effect: (tx: unknown) => unknown) => effect({ select, update, insert: () => ({ values: async () => undefined }) }),
  };
}

describe("issue PATCH refuses to close a task while its Muse run is open (AUT-770)", () => {
  const routeModules = hoistModuleGraph(registerServiceMocks, async () => {
    const [{ issueRoutes }, { errorHandler }] = await Promise.all([
      vi.importActual<typeof import("../routes/issues.js")>("../routes/issues.js"),
      vi.importActual<typeof import("../middleware/index.js")>("../middleware/index.js"),
    ]);
    return { issueRoutes, errorHandler };
  });

  function createApp(actor: Record<string, unknown> = {
    type: "board",
    userId: "local-board",
    companyIds: ["company-1"],
    source: "session",
    isInstanceAdmin: false,
  }) {
    const { issueRoutes, errorHandler } = routeModules.value;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).actor = actor;
      next();
    });
    app.use("/api", issueRoutes(stubDb() as any, {} as any));
    app.use(errorHandler);
    return app;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    openRows.rows = [];
    mockIssueService.getById.mockResolvedValue(makeIssue());
    mockIssueService.getByIdForUpdate.mockResolvedValue(makeIssue());
    mockIssueService.update.mockImplementation(async (_id: string, patch: Record<string, unknown>) => ({
      ...makeIssue(),
      ...patch,
    }));
  });

  it.each(["done", "cancelled"])("refuses status %s with 409 and names the open run", async status => {
    openRows.rows = [{ id: openRunId }];

    const res = await request(createApp())
      .patch(`/api/issues/${issueId}`)
      .send({ status });

    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ code: "muse_run_open", runId: openRunId });
    expect(res.body.error).toContain(openRunId);
    // Refused before any write or any run stop.
    expect(mockIssueService.update).not.toHaveBeenCalled();
    expect(mockHeartbeatService.cancelRun).not.toHaveBeenCalled();
  });

  it("refuses a close that also reassigns, before the reassignment stops a run", async () => {
    openRows.rows = [{ id: openRunId }];

    const res = await request(createApp())
      .patch(`/api/issues/${issueId}`)
      .send({ status: "done", assigneeAgentId: null });

    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ code: "muse_run_open", runId: openRunId });
    expect(mockIssueService.update).not.toHaveBeenCalled();
    expect(mockHeartbeatService.cancelRun).not.toHaveBeenCalled();
  });

  it("allows done when no Muse run is open", async () => {
    openRows.rows = [];

    const res = await request(createApp())
      .patch(`/api/issues/${issueId}`)
      .send({ status: "done" });

    expect(res.status).toBe(200);
    expect(mockIssueService.update).toHaveBeenCalledTimes(1);
  });

  it("does not block a non-closing status change while a Muse run is open", async () => {
    openRows.rows = [{ id: openRunId }];

    const res = await request(createApp())
      .patch(`/api/issues/${issueId}`)
      .send({ status: "todo" });

    expect(res.status).toBe(200);
    expect(mockIssueService.update).toHaveBeenCalledTimes(1);
  });
});
