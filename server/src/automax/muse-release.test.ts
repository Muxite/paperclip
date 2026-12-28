// automax (AUT-770): who may release a Muse hold, what the person confirms, and when a task close is refused.
import { describe, expect, it } from "vitest";
import {
  assertSignedInBrowserOperator, deferredMuseCloseOf, describeUnfinishedOperation, museCloseRefusal, sameOperationSet,
  isOwnRunCloseDeferrable, shouldApplyDeferredMuseClose,
} from "./muse-release.js";

describe("assertSignedInBrowserOperator", () => {
  it("lets a person signed in through the browser release a hold", () => {
    expect(() => assertSignedInBrowserOperator({ type: "board", source: "session" })).not.toThrow();
  });
  it("refuses a board API key, which acts as the owner from scripts and Claude sessions", () => {
    expect(() => assertSignedInBrowserOperator({ type: "board", source: "board_key" })).toThrow(/browser/);
  });
  it("refuses the local implicit board, even though it is trusted on this machine", () => {
    expect(() => assertSignedInBrowserOperator({ type: "board", source: "local_implicit" })).toThrow(/browser/);
  });
  it("refuses agents and anything without an actor", () => {
    expect(() => assertSignedInBrowserOperator({ type: "agent", source: "agent_jwt" })).toThrow(/browser/);
    expect(() => assertSignedInBrowserOperator({ type: "board", source: "cloud_tenant" })).toThrow(/browser/);
    expect(() => assertSignedInBrowserOperator(undefined)).toThrow(/browser/);
  });
});

describe("describeUnfinishedOperation", () => {
  it("names a tool call and marks read-only tools as reads", () => {
    expect(describeUnfinishedOperation({ action: "tool", input: { tool: "read_current_wake_comments" } })).toEqual({ name: "read_current_wake_comments", kind: "read" });
  });
  it("marks a state-changing tool as a write", () => {
    expect(describeUnfinishedOperation({ action: "tool", input: { name: "post_comment" } })).toEqual({ name: "post_comment", kind: "write" });
  });
  it("treats protocol actions as writes and an unnamed tool as unknown", () => {
    expect(describeUnfinishedOperation({ action: "finish" })).toEqual({ name: "finish", kind: "write" });
    expect(describeUnfinishedOperation({ action: "tool", input: {} })).toEqual({ name: "tool", kind: "unknown" });
    expect(describeUnfinishedOperation(null)).toEqual({ name: "unknown", kind: "write" });
  });
});

describe("sameOperationSet", () => {
  it("matches only the exact current set, in any order", () => {
    expect(sameOperationSet(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameOperationSet([], [])).toBe(true);
  });
  it("refuses a confirmation that misses an operation that appeared after the list was read", () => {
    expect(sameOperationSet(["a"], ["a", "b"])).toBe(false);
  });
  it("refuses a confirmation that names an operation no longer unfinished", () => {
    expect(sameOperationSet(["a", "c"], ["a"])).toBe(false);
  });
});

describe("museCloseRefusal", () => {
  const open = { runId: "85164d68-0000-4000-8000-000000000000" };
  it("refuses done while the Muse run is open, and names the run", () => {
    const refusal = museCloseRefusal("done", open);
    expect(refusal?.status).toBe(409);
    expect(refusal?.details).toEqual({ code: "muse_run_open", runId: open.runId });
    expect(refusal?.message).toContain(open.runId);
  });
  it("refuses cancelled while the Muse run is open, and names the run", () => {
    const refusal = museCloseRefusal("cancelled", open);
    expect(refusal?.details).toEqual({ code: "muse_run_open", runId: open.runId });
  });
  it("allows a close when no Muse run is open", () => {
    expect(museCloseRefusal("done", null)).toBeNull();
    expect(museCloseRefusal("cancelled", null)).toBeNull();
  });
  it("does not block a status that does not close the task", () => {
    expect(museCloseRefusal("in_progress", open)).toBeNull();
    expect(museCloseRefusal("in_review", open)).toBeNull();
  });
});

// AUT-515 F2 (owner answer B on AUT-824): a worker closing its own task during its run is applied when the run ends normally.
describe("deferred worker close (AUT-515 F2)", () => {
  const deferral = {
    museDeferredClose: { issueId: "i1", status: "done", expectedStatus: "in_progress", expectedAssigneeAgentId: "a1", requestedAt: "t" },
  };
  const task = { status: "in_progress", assigneeAgentId: "a1" };

  it("applies the close when the run ended normally and the task is unchanged", () => {
    expect(shouldApplyDeferredMuseClose({ status: "succeeded", contextSnapshot: deferral }, task)).toBe(true);
  });
  it("drops the close when the run failed", () => {
    expect(shouldApplyDeferredMuseClose({ status: "failed", contextSnapshot: deferral }, task)).toBe(false);
  });
  it("drops the close when the run was cancelled", () => {
    expect(shouldApplyDeferredMuseClose({ status: "cancelled", contextSnapshot: deferral }, task)).toBe(false);
  });
  it("drops the close when the task status changed in the meantime", () => {
    expect(shouldApplyDeferredMuseClose({ status: "succeeded", contextSnapshot: deferral }, { ...task, status: "in_review" })).toBe(false);
  });
  it("drops the close when the task was reassigned in the meantime", () => {
    expect(shouldApplyDeferredMuseClose({ status: "succeeded", contextSnapshot: deferral }, { ...task, assigneeAgentId: "a2" })).toBe(false);
  });
  it("drops the close when the task is gone", () => {
    expect(shouldApplyDeferredMuseClose({ status: "succeeded", contextSnapshot: deferral }, null)).toBe(false);
  });
  it("does nothing when no close was deferred", () => {
    expect(shouldApplyDeferredMuseClose({ status: "succeeded", contextSnapshot: {} }, task)).toBe(false);
  });
  it("ignores a malformed deferral", () => {
    expect(deferredMuseCloseOf({ museDeferredClose: { issueId: 5 } })).toBeNull();
    expect(deferredMuseCloseOf(null)).toBeNull();
  });
});

describe("isOwnRunCloseDeferrable (AUT-515 F2)", () => {
  const open = { runId: "run-1" };
  it("defers the close of the assignee acting from its own open run", () => {
    expect(isOwnRunCloseDeferrable({ type: "agent", agentId: "a1", runId: "run-1" }, open, "a1")).toBe(true);
  });
  it("refuses a close from a person", () => {
    expect(isOwnRunCloseDeferrable({ type: "board", agentId: null, runId: "run-1" }, open, "a1")).toBe(false);
  });
  it("refuses a close from an agent that is not the assignee, even with the assignee's run id", () => {
    expect(isOwnRunCloseDeferrable({ type: "agent", agentId: "a2", runId: "run-1" }, open, "a1")).toBe(false);
  });
  it("refuses a close from the assignee acting from another run", () => {
    expect(isOwnRunCloseDeferrable({ type: "agent", agentId: "a1", runId: "run-2" }, open, "a1")).toBe(false);
  });
  it("refuses an agent request with no run id", () => {
    expect(isOwnRunCloseDeferrable({ type: "agent", agentId: "a1", runId: null }, open, "a1")).toBe(false);
  });
  it("refuses when no run is open or the task has no assignee", () => {
    expect(isOwnRunCloseDeferrable({ type: "agent", agentId: "a1", runId: "run-1" }, null, "a1")).toBe(false);
    expect(isOwnRunCloseDeferrable({ type: "agent", agentId: "a1", runId: "run-1" }, open, null)).toBe(false);
  });
});
