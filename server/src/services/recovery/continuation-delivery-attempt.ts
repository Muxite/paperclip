import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { agents, heartbeatRuns, issueRecoveryActions, type Db } from "@paperclipai/db";
import { DELIVERY_QUEUES, notifyDeliveryWork } from "../delivery-work-notifications.js";
import { evaluateAgentInvokabilityFromDb } from "../agent-invokability.js";
import { isAgentAwaitingSetup } from "../../modules/agent-lifecycle/index.js";

export const CONTINUATION_AGENT_WAIT_BASE_MS = 60_000;
export const CONTINUATION_AGENT_WAIT_MAX_MS = 60 * 60_000;

type PendingAction = Pick<typeof issueRecoveryActions.$inferSelect, "companyId" | "id">;

const pendingDelivery = (action: PendingAction) => and(
  eq(issueRecoveryActions.companyId, action.companyId),
  eq(issueRecoveryActions.id, action.id),
  eq(issueRecoveryActions.status, "resolved"),
  sql`${issueRecoveryActions.evidence}->>'continuationDelivery' = 'pending'`,
);

/** Records a delivery attempt for a pending continuation, so the next pass tries the records not yet tried first. */
export function recordContinuationDeliveryAttempt(db: Db, action: PendingAction) {
  return db.update(issueRecoveryActions)
    .set({ evidence: sql`${issueRecoveryActions.evidence} || ${JSON.stringify(
      { continuationDeliveryAttemptedAt: new Date().toISOString() })}::jsonb` })
    .where(pendingDelivery(action));
}

export function continuationAgentWait(evidence: Record<string, unknown>, now = new Date()) {
  const recorded = Number(evidence.continuationDeliveryAgentWaits ?? 0);
  const prior = Number.isSafeInteger(recorded) && recorded > 0 ? recorded : 0;
  const delay = Math.min(CONTINUATION_AGENT_WAIT_MAX_MS, CONTINUATION_AGENT_WAIT_BASE_MS * 2 ** Math.min(prior, 20));
  return { waits: prior + 1, retryAt: new Date(now.getTime() + delay) };
}

export async function deferForUnwakeableAssignee(db: Db,
  action: PendingAction & Pick<typeof issueRecoveryActions.$inferSelect, "evidence" | "returnOwnerAgentId">, now = new Date()) {
  if (!action.returnOwnerAgentId) return false;
  return db.transaction(async tx => {
    const [owner] = await tx.select().from(agents).where(and(eq(agents.companyId, action.companyId),
      eq(agents.id, action.returnOwnerAgentId!))).for("share");
    if (!owner || (await evaluateAgentInvokabilityFromDb(tx as unknown as Db,
      isAgentAwaitingSetup(owner) ? { ...owner, status: "idle" } : owner)).invokable) return false;
    const { waits, retryAt } = continuationAgentWait(action.evidence, now);
    await tx.update(issueRecoveryActions)
      .set({ evidence: sql`${issueRecoveryActions.evidence} || ${JSON.stringify({ continuationDeliveryAttemptedAt: now.toISOString(),
        continuationDeliveryRetryAt: retryAt.toISOString(), continuationDeliveryAgentWaits: waits })}::jsonb` })
      .where(pendingDelivery(action));
    return true;
  });
}

export function continuationDeliveryDue(now: Date) {
  return sql`coalesce((${issueRecoveryActions.evidence}->>'continuationDeliveryRetryAt')::timestamptz <= ${now.toISOString()}::timestamptz, true)`;
}

export async function readmitAgentContinuations(tx: Db, input: { companyId: string; agentId: string }) {
  const waiting = and(
    eq(issueRecoveryActions.companyId, input.companyId),
    eq(issueRecoveryActions.returnOwnerAgentId, input.agentId),
    eq(issueRecoveryActions.status, "resolved"),
    sql`${issueRecoveryActions.evidence}->>'continuationDelivery' = 'pending'`,
    sql`${issueRecoveryActions.evidence} ? 'continuationDeliveryRetryAt'`,
  );
  const [any] = await tx.select({ id: issueRecoveryActions.id }).from(issueRecoveryActions).where(waiting).limit(1);
  if (!any) return;
  await notifyDeliveryWork(tx, DELIVERY_QUEUES.executionContinuation);
  await tx.update(issueRecoveryActions)
    .set({ evidence: sql`${issueRecoveryActions.evidence} - 'continuationDeliveryRetryAt' - 'continuationDeliveryAgentWaits'` })
    .where(waiting);
}

export const CONTINUATION_QUOTA_WAIT_BASE_MS = 5 * 60_000;
export const CONTINUATION_QUOTA_WAIT_MAX_MS = 24 * 60 * 60_000;
const QUOTA_FAILURE = /RESOURCE_EXHAUSTED|\b429\b|quota (?:reached|exceeded|exhausted)|usage limit|rate[ -]limit/i;
const RESETS_IN = /resets?\s+in\s+(?:(\d+)\s*d\s*)?(?:(\d+)\s*h\s*)?(?:(\d+)\s*m(?:in)?\s*)?(?:(\d+)\s*s)?/i;

type QuotaRun = Pick<typeof heartbeatRuns.$inferSelect, "status" | "error" | "errorCode" | "resultJson" | "finishedAt" | "createdAt">;

/** Whether a finished run failed because the provider plan's quota is used up (any adapter, classified or not). */
export function isProviderQuotaFailure(run: QuotaRun) {
  if (run.status !== "failed") return false;
  const result = run.resultJson && typeof run.resultJson === "object" ? run.resultJson as Record<string, unknown> : {};
  return run.errorCode === "provider_quota" || result.errorFamily === "provider_quota" || QUOTA_FAILURE.test(run.error ?? "");
}

/** Parses "Resets in 92h31m46s" (or "resets in 3h", "resets in 1d 2h") into milliseconds. */
export function parseQuotaResetMs(text: string | null | undefined) {
  const m = RESETS_IN.exec(text ?? "");
  if (!m || !m.slice(1).some(Boolean)) return null;
  const [d, h, min, s] = m.slice(1).map(v => Number(v ?? 0));
  return ((d * 24 + h) * 60 + min) * 60_000 + s * 1000;
}

/** When the quota a failed run hit is expected back: the adapter's retryNotBefore, the provider's "resets in", else null. */
export function providerQuotaResetAt(run: QuotaRun) {
  const result = run.resultJson && typeof run.resultJson === "object" ? run.resultJson as Record<string, unknown> : {};
  const stated = result.providerQuotaRetryNotBefore ?? result.retryNotBefore;
  if (typeof stated === "string" && !Number.isNaN(Date.parse(stated))) return new Date(stated);
  const ms = parseQuotaResetMs(run.error);
  const ended = run.finishedAt ?? run.createdAt;
  return ms === null || !ended ? null : new Date(ended.getTime() + ms);
}

/** How long a locked-out agent is left alone after its latest quota failure: the stated reset, else 5 min doubling per
 * consecutive quota failure, at most 24 h. */
export function providerQuotaRetryAt(recent: QuotaRun[]) {
  const latest = recent[0];
  if (!latest || !isProviderQuotaFailure(latest)) return null;
  const resetAt = providerQuotaResetAt(latest);
  if (resetAt) return resetAt;
  let streak = 0;
  while (streak < recent.length && isProviderQuotaFailure(recent[streak]!)) streak++;
  const ended = (latest.finishedAt ?? latest.createdAt)!;
  return new Date(ended.getTime() + Math.min(CONTINUATION_QUOTA_WAIT_MAX_MS, CONTINUATION_QUOTA_WAIT_BASE_MS * 2 ** Math.min(streak - 1, 20)));
}

/**
 * Holds a recovery continuation while its agent's plan quota is locked out. Re-waking a locked-out agent only
 * fails again (wonhee-reviewer, 2026-12-06..09: 21 restored-recovery wakes into a 92 h agy quota lockout). The hold
 * lasts until the provider's stated reset, or backs off exponentially when the provider names none. Any newer
 * successful run of the agent ends the hold.
 */
export async function deferForProviderQuotaLockout(db: Db,
  action: PendingAction & Pick<typeof issueRecoveryActions.$inferSelect, "evidence" | "returnOwnerAgentId">, now = new Date()) {
  if (!action.returnOwnerAgentId) return false;
  const recent = await db.select({ status: heartbeatRuns.status, error: heartbeatRuns.error, errorCode: heartbeatRuns.errorCode,
    resultJson: heartbeatRuns.resultJson, finishedAt: heartbeatRuns.finishedAt, createdAt: heartbeatRuns.createdAt })
    .from(heartbeatRuns)
    .where(and(eq(heartbeatRuns.companyId, action.companyId), eq(heartbeatRuns.agentId, action.returnOwnerAgentId),
      inArray(heartbeatRuns.status, ["succeeded", "failed"])))
    .orderBy(desc(sql`coalesce(${heartbeatRuns.finishedAt}, ${heartbeatRuns.createdAt})`)).limit(12);
  const retryAt = providerQuotaRetryAt(recent);
  if (!retryAt || retryAt.getTime() <= now.getTime()) return false;
  await db.update(issueRecoveryActions)
    .set({ evidence: sql`${issueRecoveryActions.evidence} || ${JSON.stringify({ continuationDeliveryAttemptedAt: now.toISOString(),
      continuationDeliveryRetryAt: retryAt.toISOString(), continuationDeliveryQuotaHold: true })}::jsonb` })
    .where(pendingDelivery(action));
  return true;
}
