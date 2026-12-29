// automax (AUT-844): an ask filed for the owner stays with the owner. An agent may comment on it; it may not
// move its status or assignee, or change its labels. `scripts/ask-owner withdraw` and `reroute` are the only
// agent moves, through POST /issues/:id/owner-ask/release, which allows exactly those two and nothing else.
// Lives outside routes/ and the upstream services so rebases stay clean; the hooks in upstream files are marked.
import { and, eq } from "drizzle-orm";
import { agents, issueLabels, labels } from "@paperclipai/db";
import { z } from "zod";
import { conflict } from "../errors.js";

export const OWNER_ASK_LABEL = "owner-ask";
export const HAND_OVER_LABEL = "hand-over";
export const RELEASE_ACTIONS = ["withdraw", "reroute"] as const;
/** The body of POST /issues/:id/owner-ask/release. Strict: nothing else can ride along. */
export const ownerAskReleaseBody = z.object({
  action: z.enum(RELEASE_ACTIONS),
  reason: z.string().min(1).max(2000),
  toAgentId: z.string().uuid().optional(),
  handOverLabelId: z.string().uuid().optional(),
  note: z.string().max(4000).optional(),
}).strict();
const OPEN = new Set(["backlog", "todo", "in_progress", "in_review", "blocked"]);
const KIND_LINE = /\*\*Kind:\*\*/;

export type LabelRef = { id: string; name: string };
export type AskState = {
  id: string;
  identifier: string | null;
  status: string;
  assigneeUserId: string | null;
  assigneeAgentId: string | null;
};
/** A requested change. `undefined` means the request leaves that field alone. */
export type AskMove = {
  status?: string;
  assigneeUserId?: string | null;
  assigneeAgentId?: string | null;
  labelIds?: string[];
};

/** An ask for the owner, open or closed: the owner-ask label and the owner as assignee. Recognised by the mark, not by its wording.
 *  Closed asks count too: an agent may not reopen one the owner closed. */
export function isOwnerAsk(state: Pick<AskState, "assigneeUserId">, labelRefs: LabelRef[]): boolean {
  return labelRefs.some((l) => l.name === OWNER_ASK_LABEL) && Boolean(state.assigneeUserId);
}

/** An ask for the owner that is still open: the only kind a withdraw or reroute may touch. */
export function isOpenOwnerAsk(state: Pick<AskState, "status" | "assigneeUserId">, labelRefs: LabelRef[]): boolean {
  return isOwnerAsk(state, labelRefs) && OPEN.has(state.status);
}

/** Why an agent may not make this move, or null when it may. Only agents are refused; the owner's own writes pass. */
export function ownerAskMoveRefusal(state: AskState, labelRefs: LabelRef[], move: AskMove): string | null {
  if (!isOwnerAsk(state, labelRefs)) return null;
  const changed =
    (move.status !== undefined && move.status !== state.status) ||
    (move.assigneeUserId !== undefined && move.assigneeUserId !== state.assigneeUserId) ||
    (move.assigneeAgentId !== undefined && move.assigneeAgentId !== state.assigneeAgentId) ||
    (move.labelIds !== undefined && !sameIds(move.labelIds, labelRefs.map((l) => l.id)));
  if (!changed) return null;
  return ownerAskRefusalText(state.identifier);
}

/** The message an agent gets for any move on an open ask for the owner (the lock, the release route, the reopen path). */
export function ownerAskRefusalText(identifier: string | null): string {
  return `${identifier ?? "This task"} is an ask for the owner, so only the owner can move, answer, close or cancel it. ` +
    "Agents may comment on it. Leave your task blocked on it. If the ask is no longer needed, run " +
    `scripts/ask-owner withdraw ${identifier} --because "<what you saw>".`;
}

function sameIds(a: string[], b: string[]): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((id) => y.has(id));
}

/** The release an agent may make on an owner ask, or the reason it may not. Pure: the route does the writes. */
export function ownerAskReleaseRefusal(
  state: AskState & { description: string | null },
  labelRefs: LabelRef[],
  body: { action: (typeof RELEASE_ACTIONS)[number]; reason: string; toAgentId?: string },
): string | null {
  if (!isOpenOwnerAsk(state, labelRefs)) return `${state.identifier} is not an open ask for the owner.`;
  if (body.action === "withdraw") {
    if (body.reason.trim().split(/\s+/).length < 6) return "say what you saw that makes the ask unneeded: a run, a file, a setting, with its time";
    return null;
  }
  // reroute: a routine step, never one the owner's own rules mark (a Kind line means the owner's step).
  if (!body.toAgentId) return "reroute needs toAgentId, the agent that takes the routine step";
  if (state.description && KIND_LINE.test(state.description)) return `${state.identifier} names a kind, so it stays with the owner.`;
  return null;
}

/** The labels on an issue, read inside the caller's transaction when it has one. */
export async function ownerAskLabels(db: any, issueId: string): Promise<LabelRef[]> {
  return db
    .select({ id: labels.id, name: labels.name })
    .from(issueLabels)
    .innerJoin(labels, eq(labels.id, issueLabels.labelId))
    .where(eq(issueLabels.issueId, issueId));
}

/** Cheap first test: only a task with the owner as assignee can be an ask, so labels are read only for those. */
export function mayBeOwnerAsk(state: Pick<AskState, "assigneeUserId">): boolean {
  return Boolean(state.assigneeUserId);
}

/** True when the task is an ask for the owner right now, open or closed (reads its labels only when it could be one). */
export async function isOwnerAskNow(db: any, state: AskState): Promise<boolean> {
  return mayBeOwnerAsk(state) && isOwnerAsk(state, await ownerAskLabels(db, state.id));
}

/** True when `guard` (caller-rules.ts ownerAskGuard) holds this caller back and the issue is an open owner ask. */
export async function ownerAskHeld(db: any, state: AskState, guard: false | (() => boolean)): Promise<boolean> {
  return guard !== false && await isOwnerAskNow(db, state) && guard();
}

/** Throws the conflict when an agent request would move an open owner ask. `agent` is true for agents, and for a key of the
 *  owner's account while the caller rules hold it back (caller-rules.ts). A function is asked only when there is a move to refuse. */
export async function assertOwnerAskMoveAllowed(db: any, state: AskState, move: AskMove, agent: boolean | (() => boolean)): Promise<void> {
  if (!agent || !mayBeOwnerAsk(state)) return;
  const refusal = ownerAskMoveRefusal(state, await ownerAskLabels(db, state.id), move);
  if (refusal && (agent === true || (typeof agent === "function" && agent()))) throw ownerAskConflict(refusal);
}

export function ownerAskConflict(message: string) {
  return conflict(message, { code: "owner_ask_locked" });
}

/** A reroute target must be an agent of this company that is not paused or terminated. */
export async function activeAgentIn(db: any, companyId: string, agentId: string): Promise<boolean> {
  const rows = await db
    .select({ status: agents.status })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.companyId, companyId)));
  return rows.length === 1 && !["paused", "terminated"].includes(rows[0].status);
}

/** Labels after a reroute: every label but owner-ask (the step is no longer an ask), plus the hand-over label. */
export function rerouteLabelIds(current: LabelRef[], handOverLabelId: string | undefined): string[] {
  const kept = current.filter((l) => l.name !== OWNER_ASK_LABEL).map((l) => l.id);
  return [...new Set([...kept, ...(handOverLabelId ? [handOverLabelId] : [])])];
}
