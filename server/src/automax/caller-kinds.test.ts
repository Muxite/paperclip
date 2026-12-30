// automax (AUT-952, step 2): chat sessions and host scripts have their own scope; the owner's browser keeps everything.
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { errorHandler } from "../middleware/index.js";
import { CHAT_EMAIL, HOST_EMAIL, callerKind, callerKindGuard, hostInstructionsDir, hostMayUseInstructions } from "./caller-kinds.js";

const saved = process.env.AUTOMAX_CALLER_RULES;
let seen: any;
const lookups = {
  frontDoorId: async () => "door-agent",
  ownCancellable: async (id: string) => id === "mine",
};

function as(email: string | null, source = "board_key") {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.actor = { type: "board", userId: "u1", userEmail: email, source } as never; next(); });
  app.use("/api", callerKindGuard(lookups));
  app.all("/api/*splat", (req, res) => { seen = { path: req.path, body: req.body }; res.json({ ok: true }); });
  app.use(errorHandler);
  return app;
}

describe("three kinds of caller (AUT-952 step 2)", () => {
  beforeEach(() => { process.env.AUTOMAX_CALLER_RULES = "on"; seen = undefined; });
  afterEach(() => { if (saved === undefined) delete process.env.AUTOMAX_CALLER_RULES; else process.env.AUTOMAX_CALLER_RULES = saved; });

  it("tells the kinds apart; a browser session is always the owner", () => {
    expect(callerKind({ type: "board", source: "board_key", userEmail: CHAT_EMAIL })).toBe("chat");
    expect(callerKind({ type: "board", source: "board_key", userEmail: HOST_EMAIL })).toBe("host");
    expect(callerKind({ type: "board", source: "session", userEmail: CHAT_EMAIL })).toBe("owner");
    expect(callerKind({ type: "board", source: "board_key", userEmail: "o@x" })).toBe("owner");
  });

  it("refuses a chat key that answers or closes an owner question, with chat_session_scope", async () => {
    const r = await request(as(CHAT_EMAIL)).post("/api/issues/i1/interactions/x/respond").send({});
    expect(r.status).toBe(403);
    expect(r.body.details?.code ?? r.body.code).toBe("chat_session_scope");
    expect((await request(as(CHAT_EMAIL)).patch("/api/issues/i1").send({ status: "done" })).status).toBe(403);
    expect((await request(as(CHAT_EMAIL)).patch("/api/agents/a1").send({ name: "x" })).status).toBe(403);
  });

  it("lets the owner's browser do the same", async () => {
    expect((await request(as("o@x", "session")).post("/api/issues/i1/interactions/x/respond").send({})).status).toBe(200);
  });

  it("lets a chat key comment, with nothing that changes status", async () => {
    const r = await request(as(CHAT_EMAIL)).post("/api/issues/i1/comments").send({ body: "hi", reopen: true, interrupt: true });
    expect(r.status).toBe(200);
    expect(seen.body).toEqual({ body: "hi" });
  });

  it("files a chat request at the front door, to do, no parent, keeping the named worker as a line", async () => {
    await request(as(CHAT_EMAIL)).post("/api/companies/c1/issues")
      .send({ title: "t", description: "d", assigneeAgentId: "worker", parentId: "p", status: "in_progress" }).expect(200);
    expect(seen.body.assigneeAgentId).toBe("door-agent");
    expect(seen.body.status).toBe("todo");
    expect(seen.body.parentId).toBeUndefined();
    expect(seen.body.description).toContain("give this to agent worker");
  });

  it("lets a chat key cancel only its own unstarted request", async () => {
    expect((await request(as(CHAT_EMAIL)).patch("/api/issues/mine").send({ status: "cancelled" })).status).toBe(200);
    expect((await request(as(CHAT_EMAIL)).patch("/api/issues/other").send({ status: "cancelled" })).status).toBe(403);
    expect((await request(as(CHAT_EMAIL)).patch("/api/issues/mine").send({ status: "done" })).status).toBe(403);
  });

  it("host: everything but budgets, members, keys and instance settings", async () => {
    expect((await request(as(HOST_EMAIL)).patch("/api/issues/i1").send({ status: "done" })).status).toBe(200);
    expect((await request(as(HOST_EMAIL)).patch("/api/agents/a1/budgets").send({})).status).toBe(403);
    expect((await request(as(HOST_EMAIL)).post("/api/board-api-keys").send({})).status).toBe(403);
    expect((await request(as(HOST_EMAIL)).patch("/api/instance/settings/general").send({})).status).toBe(403);
  });

  it("watch only logs; off changes nothing", async () => {
    process.env.AUTOMAX_CALLER_RULES = "watch";
    expect((await request(as(CHAT_EMAIL)).patch("/api/issues/i1").send({ status: "done" })).status).toBe(200);
    process.env.AUTOMAX_CALLER_RULES = "off";
    expect((await request(as(CHAT_EMAIL)).patch("/api/issues/i1").send({ status: "done" })).status).toBe(200);
  });

  it("GET is never held back", async () => {
    expect((await request(as(CHAT_EMAIL)).get("/api/issues/i1")).status).toBe(200);
  });

  it("lets the host key name an agent's text only inside the folder the sync writes", () => {
    const host = { type: "board", source: "board_key", userEmail: HOST_EMAIL };
    const dir = hostInstructionsDir();
    const file = { instructionsFilePath: `${dir}/automax-vision.md` };
    expect(hostMayUseInstructions(host, file)).toBe(true);
    expect(hostMayUseInstructions(host, { ...file, instructionsRootPath: dir, instructionsEntryFile: "automax-vision.md" })).toBe(true);
    for (const bad of [
      {}, null, { instructionsFilePath: "/etc/passwd" }, { instructionsFilePath: `${dir}/../paperclip-host.env` },
      { instructionsFilePath: `${dir}-other/a.md` }, { instructionsFilePath: "a.md" }, { ...file, agentsMdPath: "/etc/passwd" },
      { ...file, instructionsRootPath: "/etc" }, { ...file, instructionsRootPath: dir, instructionsEntryFile: "../../x" },
    ]) expect(hostMayUseInstructions(host, bad)).toBe(false);
    for (const userEmail of [CHAT_EMAIL, "o@x"]) expect(hostMayUseInstructions({ ...host, userEmail }, file)).toBe(false);
    expect(hostMayUseInstructions({ ...host, type: "agent" }, file)).toBe(false);
  });
});
