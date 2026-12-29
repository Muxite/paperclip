// automax (AUT-952, step 1 of docs/FRONT_DOOR.md): only a browser speaks for the owner. Timers, scripts and chat
// sessions use a key of the owner's account, so without this a script can answer or close the owner's own questions.
// AUTOMAX_CALLER_RULES: `on` refuses, `watch` only logs what would be refused, anything else changes nothing.
import type { Request, Response, NextFunction } from "express";
import { forbidden } from "../errors.js";
import { logger } from "../middleware/logger.js";

type Caller = { type?: string; source?: string };

export function callerRules(env: NodeJS.ProcessEnv = process.env): "off" | "watch" | "on" {
  const mode = env.AUTOMAX_CALLER_RULES;
  return mode === "on" || mode === "watch" ? mode : "off";
}

/** The owner's account, but not from their browser: a board key, or an app that signed in with one. */
export function isOwnerByKey(actor: Caller): boolean {
  return actor.type === "board" && (actor.source === "board_key" || actor.source === "mcp_oauth");
}

/** True when this caller is held back from acting as the owner. Logs it in both modes; refuses only when `on`. */
export function heldBackFromOwner(actor: Caller, what: string): boolean {
  if (!isOwnerByKey(actor)) return false;
  const mode = callerRules();
  if (mode === "off") return false;
  logger.warn({ mode, what, source: actor.source }, "automax caller rules: a key acted as the owner");
  return mode === "on";
}

/** Asked before looking a question up: false when this caller may act on the owner's questions, so nothing is read for them.
 *  Otherwise a function that says, once the question is known to be the owner's, whether to refuse (and logs a key). */
export function ownerAskGuard(actor: Caller, what: string): false | (() => boolean) {
  if (actor.type === "agent") return () => true;
  return isOwnerByKey(actor) && callerRules() !== "off" && (() => heldBackFromOwner(actor, what));
}

/** Everything that decides one of the owner's questions, cards or approvals. `withdraw` stays with whoever asked. */
export const OWNER_DECISION_PATHS = {
  interactions: ["accept", "reject", "respond", "verdicts", "dismiss", "skip", "cancel"].map(
    (step) => `/issues/:id/interactions/:interactionId/${step}`),
  approvals: ["approve", "reject", "request-revision", "cancel"].map((step) => `/approvals/:id/${step}`),
};

export function ownerDecidesInBrowser(req: Request, _res: Response, next: NextFunction) {
  if (!heldBackFromOwner(req.actor, `${req.method} ${req.path}`)) return next();
  next(forbidden("Only the owner decides this, signed in with a browser. A key can't answer, accept, reject or approve for them. " +
    "Leave the question open, or write a comment.", { code: "owner_browser_only" }));
}

/** A key that can approve or make another key never really ends, and its successor carries no trace of a person. */
export function ownerMakesKeysInBrowser(req: Request, _res: Response, next: NextFunction) {
  if (!heldBackFromOwner(req.actor, `${req.method} ${req.path}`)) return next();
  next(forbidden("Only the owner makes or renews a key, signed in with a browser. Send them the approval link.", { code: "owner_browser_only" }));
}
