// automax (docs/MUSE.md, rule 1): a question starts only while Muse is there. Muse calls us, we can't call it; it is
// there about once an hour, sometimes for two minutes. Before this, a question's clock ran while Muse was away.
import { and, eq, isNull } from "drizzle-orm";
import { heartbeatRuns, museAgentBindings as bindings, type Db } from "@paperclipai/db";
import { notifyQueuedRunDispatch } from "../services/run-dispatch-notifications.js";

/** Muse polls every 5 seconds while it is there. */
export const MUSE_PRESENT_MS = 90_000;
const WAKE_EVERY_MS = 15_000;

// The database learns of a contact up to 30 seconds late, which can be a quarter of a visit. This process hears it first.
const lastContact = new Map<string, number>();
const lastWake = new Map<string, number>();

export async function musePresent(db: Pick<Db, "select">, companyId: string, agentId: string, now = Date.now()): Promise<boolean> {
  const [binding] = await db.select({ id: bindings.id, contactAt: bindings.receiverContactAt }).from(bindings)
    .where(and(eq(bindings.companyId, companyId), eq(bindings.agentId, agentId), isNull(bindings.revokedAt)));
  if (!binding) return false;
  return now - Math.max(lastContact.get(binding.id) ?? 0, binding.contactAt?.getTime() ?? 0) <= MUSE_PRESENT_MS;
}

/** Every contact may start the queue: a question can arrive, or the previous one end, in the middle of a visit. */
export async function noteMuseContact(db: Db, binding: { id: string; companyId: string; agentId: string }, now = Date.now()): Promise<boolean> {
  lastContact.set(binding.id, now);
  if (now - (lastWake.get(binding.id) ?? 0) < WAKE_EVERY_MS) return false;
  const [waiting] = await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, binding.companyId), eq(heartbeatRuns.agentId, binding.agentId), eq(heartbeatRuns.status, "queued"))).limit(1);
  if (!waiting) return false;
  lastWake.set(binding.id, now);
  await db.transaction(tx => notifyQueuedRunDispatch(tx, { companyId: binding.companyId }));
  return true;
}
