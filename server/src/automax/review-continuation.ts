// automax (AUT-825): a review that was cut off (timeout, lost process) goes on in a fresh run, like any other work.
// Upstream leaves every task in review to a person, which is right when the reviewer is a person or nobody is named.
// When the review stage waits for an agent and that agent's own run was the one cut off, no person has a turn: the
// task would stay held for good (AUT-868). Nothing is approved or sent back; the task stays in review.
import type { issues } from "@paperclipai/db";
import { parseIssueExecutionState } from "../services/issue-execution-policy.js";

/** True when the task is in review and its pending stage waits for exactly this agent. */
export function reviewTurnBelongsToAgent(issue: Pick<typeof issues.$inferSelect, "status" | "executionState">, agentId: string): boolean {
  if (issue.status !== "in_review") return false;
  const state = parseIssueExecutionState(issue.executionState);
  return state?.status === "pending" && state.currentParticipant?.type === "agent" && state.currentParticipant.agentId === agentId;
}
