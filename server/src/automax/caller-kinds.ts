// automax (AUT-952, step 2 of docs/FRONT_DOOR.md "three kinds of caller"). Two accounts with no password: `automax-host`
// (timers and services) and `automax-chat` (chat sessions and anything that names no file). One check in front of the
// write routes asks the table below. Modes are those of AUTOMAX_CALLER_RULES (caller-rules.ts): `watch` only logs.
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import { agents, issues } from "@paperclipai/db";
import type { Request, RequestHandler } from "express";
import { forbidden } from "../errors.js";
import { logger } from "../middleware/logger.js";
import { callerRules } from "./caller-rules.js";

export const HOST_EMAIL = "automax-host@automax.invalid";
export const CHAT_EMAIL = "automax-chat@automax.invalid";
export const CHAT_NAME = "chat session";
export const HOST_NAME = "automax host";
export const FRONT_DOOR_AGENT = "automax-front-door";

export type Kind = "owner" | "host" | "chat";
type Actor = { type?: string; source?: string; userEmail?: string | null };

/** Only a key can be a host or a chat caller; a browser session is always the owner. */
export function callerKind(actor: Actor): Kind {
  if (actor.type !== "board" || actor.source !== "board_key") return "owner";
  if (actor.userEmail === CHAT_EMAIL) return "chat";
  if (actor.userEmail === HOST_EMAIL) return "host";
  return "owner";
}

/** Where automax's agent sync writes each agent's rendered role text. */
export function hostInstructionsDir(): string {
  return path.resolve(process.env.AUTOMAX_INSTRUCTIONS_DIR || path.join(os.homedir(), ".local/share/automax/instructions"));
}

/** Upstream lets only an instance admin point an agent at a text file outside Paperclip's own folder, because the path could name any
 * file on the host. The host key may do it for the one folder the sync writes, so it needs no admin role (AUT-952). */
export function hostMayUseInstructions(actor: Actor, adapterConfig: unknown): boolean {
  if (callerKind(actor) !== "host" || !adapterConfig || typeof adapterConfig !== "object") return false;
  const c = adapterConfig as Record<string, unknown>;
  const text = (key: string) => (typeof c[key] === "string" ? (c[key] as string).trim() : "");
  const root = text("instructionsRootPath");
  const named = ["instructionsFilePath", "agentsMdPath", "instructionsRootPath"].map(text).filter(Boolean);
  if (root && text("instructionsEntryFile")) named.push(path.resolve(root, text("instructionsEntryFile")));
  const dir = hostInstructionsDir();
  return named.length > 0 && named.every((p) => {
    const full = path.resolve(p);
    return path.isAbsolute(p) && (full === dir || full.startsWith(dir + path.sep));
  });
}

const seg = "[^/]+";
const re = (p: string) => new RegExp(`^${p.replace(/:\w+/g, seg)}/?$`);

/** Host scripts: what the sync and upkeep do today, no budgets, no members or keys, no instance settings. */
const HOST_DENIED = [
  "/companies/:id/budgets", "/agents/:id/budgets", "/companies/:id/budget-policies", "/budget-policies(/.*)?",
  "/board-api-keys(/.*)?", "/cli-auth(/.*)?", "/invites(/.*)?", "/companies/:id/invites(/.*)?",
  "/companies/:id/members(/.*)?", "/companies/:id/join-requests(/.*)?", "/companies/:id/user-directory(/.*)?",
  "/instance(/.*)?", "/admin(/.*)?",
].map((p) => new RegExp(`^${p.replace(/:\w+/g, seg)}/?$`));

const CHAT_COMMENT = re("/issues/:id/comments");
const CHAT_READ = re("/issues/:id/read");
const CHAT_ATTACH = re("/companies/:id/issues/:id/attachments");
const CHAT_CREATE = re("/companies/:id/issues");
const CHAT_ISSUE = re("/issues/:id");

const REFUSAL = "A chat session can read, comment, attach files and file a request. Everything else belongs to the owner or a worker: " +
  "file a request (`scripts/door queue \"<words>\"`) or comment.";

export type Lookups = {
  /** The agent that takes every request a chat session files. */
  frontDoorId(companyId: string): Promise<string | null>;
  /** A request this account made that nobody has started: the only issue it may cancel. */
  ownCancellable(issueId: string, userId: string | undefined): Promise<boolean>;
};

export function dbLookups(db: Db): Lookups {
  return {
    async frontDoorId(companyId) {
      const row = await db.select({ id: agents.id }).from(agents)
        .where(and(eq(agents.companyId, companyId), eq(agents.name, FRONT_DOOR_AGENT))).then((r) => r[0]);
      return row?.id ?? null;
    },
    async ownCancellable(issueId, userId) {
      if (!userId) return false;
      const row = await db.select({ by: issues.createdByUserId, status: issues.status, started: issues.startedAt }).from(issues)
        .where(eq(issues.id, issueId)).then((r) => r[0]);
      return Boolean(row && row.by === userId && row.started === null && ["backlog", "todo"].includes(row.status));
    },
  };
}

type Verdict = { ok: true; rewrite?: () => void } | { ok: false; code: string; message: string };

async function chatVerdict(req: Request, lookups: Lookups): Promise<Verdict> {
  const path = req.path;
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  if (req.method === "POST" && CHAT_COMMENT.test(path)) {
    // A comment changes no status: strip what would reopen, resume, interrupt or speak for someone else.
    return { ok: true, rewrite() {
      for (const k of ["reopen", "resume", "interrupt", "onBehalfOfUserId", "authorType", "presentation", "metadata"]) delete body[k];
    } };
  }
  if (req.method === "POST" && (CHAT_READ.test(path) || CHAT_ATTACH.test(path))) return { ok: true };
  if (req.method === "POST" && CHAT_CREATE.test(path)) {
    const companyId = path.split("/")[2];
    const door = await lookups.frontDoorId(companyId);
    if (!door) return { ok: false, code: "chat_session_scope", message: `${REFUSAL} (no ${FRONT_DOOR_AGENT} to file at)` };
    return { ok: true, rewrite() {
      const named = body.assigneeAgentId && body.assigneeAgentId !== door ? String(body.assigneeAgentId) : null;
      for (const k of ["parentId", "assigneeUserId", "blockedByIssueIds", "labelIds", "priority", "projectId", "goalId", "executionPolicy"]) delete body[k];
      body.assigneeAgentId = door;
      body.status = "todo";
      if (named) body.description = `Wish of the session: give this to agent ${named}.\n\n${typeof body.description === "string" ? body.description : ""}`;
    } };
  }
  if (req.method === "PATCH" && CHAT_ISSUE.test(path)) {
    const keys = Object.keys(body).filter((k) => k !== "comment");
    if (keys.length === 1 && body.status === "cancelled" && await lookups.ownCancellable(path.split("/")[2], req.actor.userId)) return { ok: true };
  }
  return { ok: false, code: "chat_session_scope", message: REFUSAL };
}

export function callerKindGuard(lookups: Lookups): RequestHandler {
  return async (req, _res, next) => {
    try {
      if (["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) return next();
      const mode = callerRules();
      if (mode === "off") return next();
      const kind = callerKind(req.actor);
      if (kind === "owner") return next();
      let verdict: Verdict = { ok: true };
      if (kind === "chat") verdict = await chatVerdict(req, lookups);
      else if (HOST_DENIED.some((r) => r.test(req.path))) {
        verdict = { ok: false, code: "host_scope", message: "A host script can't change budgets, members, keys or instance settings. The owner does that in the browser." };
      }
      if (verdict.ok) {
        if (mode === "on") verdict.rewrite?.();
        return next();
      }
      logger.warn({ mode, kind, route: `${req.method} ${req.path}` }, "automax caller rules: a caller went past its scope");
      if (mode === "watch") return next();
      next(forbidden(verdict.message, { code: verdict.code }));
    } catch (err) {
      next(err);
    }
  };
}
