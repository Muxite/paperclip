// automax (AUT-770): a queued run refused by an external hold says so on its task, once per distinct refusal, instead of sitting silently as queued.
import { eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { heartbeatRuns } from "@paperclipai/db";
import type { HttpError } from "../errors.js";
import { logActivity } from "../services/activity-log.js";

export async function noteExternalAdmissionHeld(db: Db, run: typeof heartbeatRuns.$inferSelect, err: HttpError): Promise<void> {
  const details = (err.details ?? {}) as { code?: unknown; holdRunId?: unknown };
  if (details.code !== "external_agent_overlap") return;
  const prior = (run.resultJson ?? {}) as Record<string, unknown>;
  if ((prior.admissionHeld as { message?: string } | undefined)?.message === err.message) return;
  const holdRunId = typeof details.holdRunId === "string" ? details.holdRunId : null;
  await db.update(heartbeatRuns).set({
    resultJson: { ...prior, admissionHeld: { code: "external_agent_overlap", message: err.message, holdRunId, at: new Date().toISOString() } },
  }).where(eq(heartbeatRuns.id, run.id));
  const snapshot = (run.contextSnapshot ?? {}) as Record<string, unknown>;
  const issueId = typeof snapshot.issueId === "string" && snapshot.issueId ? snapshot.issueId : null;
  if (issueId) {
    const { issueService } = await import("../services/issues.js");
    await issueService(db).addComment(issueId, `Not started: ${err.message}`, {}, { authorType: "system" });
  }
  await logActivity(db, {
    companyId: run.companyId, actorType: "system", actorId: "paperclip", action: "heartbeat.admission_held",
    entityType: "agent", entityId: run.agentId, details: { runId: run.id, holdRunId, message: err.message },
  });
}
