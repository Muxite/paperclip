// automax (AUT-770): a queued run refused by a Muse hold says so on its task once per refusal, and other refusals stay quiet.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { conflict } from "../errors.js";
import type { Db } from "@paperclipai/db";

const h = vi.hoisted(() => ({ logActivity: vi.fn(), addComment: vi.fn() }));
vi.mock("../services/activity-log.js", () => ({ logActivity: h.logActivity }));
vi.mock("../services/issues.js", () => ({ issueService: () => ({ addComment: h.addComment }) }));
import { noteExternalAdmissionHeld } from "./admission-held.js";

const HOLD = "Muse is held by run 85164d68-0000-4000-8000-000000000000. External work is live or unresolved for this agent.";
function fakeDb() {
  const sets: Record<string, unknown>[] = [];
  const db = { update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { sets.push(values); } }) }) };
  return { db: db as unknown as Db, sets };
}
const run = (resultJson: Record<string, unknown> | null = null) => ({ id: "r1", companyId: "c1", agentId: "a1", resultJson, contextSnapshot: { issueId: "i1" } }) as any;

describe("noteExternalAdmissionHeld", () => {
  beforeEach(() => { h.logActivity.mockReset(); h.addComment.mockReset(); });

  it("names the holding run on the task and in the activity log, once", async () => {
    const { db, sets } = fakeDb();
    await noteExternalAdmissionHeld(db, run(), conflict(HOLD, { code: "external_agent_overlap", holdRunId: "85164d68-0000-4000-8000-000000000000" }));
    expect(sets[0].resultJson).toMatchObject({ admissionHeld: { code: "external_agent_overlap", message: HOLD, holdRunId: "85164d68-0000-4000-8000-000000000000" } });
    expect(h.addComment).toHaveBeenCalledWith("i1", `Not started: ${HOLD}`, {}, { authorType: "system" });
    expect(h.logActivity).toHaveBeenCalledWith(db, expect.objectContaining({ action: "heartbeat.admission_held", companyId: "c1" }));
  });

  it("does not repeat the same refusal on every claim pass", async () => {
    const { db, sets } = fakeDb();
    await noteExternalAdmissionHeld(db, run({ admissionHeld: { message: HOLD } }), conflict(HOLD, { code: "external_agent_overlap", holdRunId: "x" }));
    expect(sets).toHaveLength(0);
    expect(h.addComment).not.toHaveBeenCalled();
  });

  it("stays quiet for other refusals", async () => {
    const { db, sets } = fakeDb();
    await noteExternalAdmissionHeld(db, run(), conflict("Run slots are full", { code: "agent_run_slots_full" }));
    expect(sets).toHaveLength(0);
    expect(h.addComment).not.toHaveBeenCalled();
    expect(h.logActivity).not.toHaveBeenCalled();
  });
});
