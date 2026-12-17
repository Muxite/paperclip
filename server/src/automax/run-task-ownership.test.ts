// automax: the rule that a legacy run which handed its own task to another agent can no longer change it
// (250367f54a), unit-level.
import { describe, expect, it } from "vitest";
import { assertHandedOffRunTaskOwnership } from "../run-task-ownership.js";

const companyId = "c0000000-0000-4000-8000-000000000000";
const issueId = "i0000000-0000-4000-8000-000000000000";
const maker = "a0000000-0000-4000-8000-000000000001";
const lead = "a0000000-0000-4000-8000-000000000002";

const run = (over: Record<string, unknown> = {}) => ({
  companyId, agentId: maker, runtimeMode: "legacy",
  contextSnapshot: { issueId, agentSelfHandoffIssueId: issueId, agentSelfHandoffTo: lead }, ...over,
});
const issue = (over: Record<string, unknown> = {}) => ({ id: issueId, companyId, assigneeAgentId: lead, assigneeUserId: null,
  ...over });
const check = (r: unknown, i: unknown) => () => assertHandedOffRunTaskOwnership(r as never, i as never);

describe("assertHandedOffRunTaskOwnership, agent self-handoff (automax)", () => {
  it("rejects the outgoing run once its task belongs to the successor", () => {
    expect(check(run(), issue())).toThrow(expect.objectContaining({ status: 403,
      details: expect.objectContaining({ code: "issue_handed_off", issueId }) }));
  });

  it("rejects it when the task moved on again to a third agent or went unassigned", () => {
    expect(check(run(), issue({ assigneeAgentId: "a0000000-0000-4000-8000-000000000003" }))).toThrow();
    expect(check(run(), issue({ assigneeAgentId: null }))).toThrow();
  });

  it("lets the run act again once the task is handed back to its agent", () => {
    expect(check(run(), issue({ assigneeAgentId: maker }))).not.toThrow();
  });

  it("does not apply to another task, another company, a native run, or a run without the mark", () => {
    expect(check(run(), issue({ id: "i0000000-0000-4000-8000-000000000009" }))).not.toThrow();
    expect(check(run(), issue({ companyId: "c0000000-0000-4000-8000-000000000009" }))).not.toThrow();
    expect(check(run({ runtimeMode: "native", contextSnapshot: { issueId, agentSelfHandoffIssueId: issueId } }), issue()))
      .not.toThrow();
    expect(check(run({ contextSnapshot: { issueId } }), issue())).not.toThrow();
    expect(check(null, issue())).not.toThrow();
  });

  it("treats a run row without agentId as not the assignee", () => {
    expect(check(run({ agentId: undefined }), issue())).toThrow();
  });
});
