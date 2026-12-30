// automax (AUT-1512): a board event starts a named program, so a timer need not ask "did something happen?" every minute.
// Rules live in a JSON file read again whenever it changes (no restart). A hook never throws into the board; a missed
// event is covered by the slow floor timer kept behind each hook.
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { LiveEvent } from "@paperclipai/shared";
import { subscribeAllCompanyLiveEvents } from "../services/live-events.js";
import { logger } from "../middleware/logger.js";

export type HookMatch = {
  type: string; // live event type, e.g. "heartbeat.run.status" or "activity.logged"
  status?: string[]; // payload.status, or payload.details.status for an activity
  action?: string[]; // payload.action of an activity
  errorCode?: string[]; // payload.errorCode of a run
};
export type HookRule = {
  name: string;
  on: HookMatch[];
  run: string[]; // argv, never a shell line
  minIntervalSec?: number; // earliest next start after the last one began (default 20)
  followUpSec?: number; // one more start this long after an event-caused start, for a program that waits out a quiet time itself
};

const inList = (list: string[] | undefined, v: unknown) => !list || (typeof v === "string" && list.includes(v));

export function eventMatches(m: HookMatch, ev: Pick<LiveEvent, "type" | "payload">): boolean {
  if (ev.type !== m.type) return false;
  const p = (ev.payload ?? {}) as Record<string, unknown>;
  const details = (p.details && typeof p.details === "object" ? p.details : {}) as Record<string, unknown>;
  return inList(m.action, p.action) && inList(m.status, p.status ?? details.status) && inList(m.errorCode, p.errorCode);
}

export function parseRules(text: string): HookRule[] {
  const doc = JSON.parse(text) as { hooks?: unknown };
  if (!Array.isArray(doc.hooks)) return [];
  return (doc.hooks as HookRule[]).filter(r =>
    r && typeof r.name === "string" && Array.isArray(r.on) && r.on.length > 0
    && Array.isArray(r.run) && r.run.length > 0 && r.run.every(a => typeof a === "string"));
}

type State = { running: boolean; pending: boolean; lastStart: number; timer: unknown };
export type Spawner = (argv: string[]) => Promise<number>;

const defaultSpawn: Spawner = argv => new Promise(resolve => {
  const child = spawn(argv[0]!, argv.slice(1), { stdio: "ignore" });
  child.on("error", () => resolve(127));
  child.on("exit", code => resolve(code ?? 1));
});

/** Coalesces bursts: one start at a time per hook; an event during a run causes exactly one more start after it, no sooner than minIntervalSec. */
export function createHookRunner(opts: { spawner?: Spawner; now?: () => number; setTimer?: (fn: () => void, ms: number) => unknown } = {}) {
  const spawner = opts.spawner ?? defaultSpawn;
  const now = opts.now ?? Date.now;
  const setT = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const states = new Map<string, State>();
  const counts = new Map<string, number>();

  function fire(rule: HookRule, st: State, followUp = false) {
    st.running = true; st.pending = false; st.lastStart = now(); st.timer = null;
    counts.set(rule.name, (counts.get(rule.name) ?? 0) + 1);
    void spawner(rule.run).then(code => {
      if (code !== 0) logger.warn({ hook: rule.name, code }, "board hook program failed; the floor timer covers it");
    }).catch(() => {}).finally(() => {
      st.running = false;
      if (rule.followUpSec && !followUp) setT(() => { if (st.running) st.pending = true; else fire(rule, st, true); }, rule.followUpSec * 1000);
      if (st.pending) schedule(rule, st);
    });
  }
  function schedule(rule: HookRule, st: State) {
    if (st.running) { st.pending = true; return; }
    const wait = Math.max(0, st.lastStart + (rule.minIntervalSec ?? 20) * 1000 - now());
    if (wait === 0) return fire(rule, st);
    st.pending = true;
    if (!st.timer) st.timer = setT(() => fire(rule, st), wait);
  }
  return {
    dispatch(rules: HookRule[], ev: Pick<LiveEvent, "type" | "payload">) {
      for (const rule of rules) {
        if (!rule.on.some(m => eventMatches(m, ev))) continue;
        let st = states.get(rule.name);
        if (!st) states.set(rule.name, st = { running: false, pending: false, lastStart: 0, timer: null });
        schedule(rule, st);
      }
    },
    counts: () => Object.fromEntries(counts),
  };
}

export function hooksFilePath(): string {
  return process.env.AUTOMAX_BOARD_HOOKS || join(homedir(), ".local/share/automax/board-hooks.json");
}

/** Rules, re-read when the file's mtime changes; a broken file keeps the last good rules. */
export function createRuleSource(path: string) {
  let mtime = -1; let rules: HookRule[] = [];
  return () => {
    try {
      const st = statSync(path).mtimeMs;
      if (st !== mtime) { mtime = st; rules = parseRules(readFileSync(path, "utf8")); }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") { rules = []; mtime = -1; }
      else { logger.warn({ err }, "board hooks file unreadable; keeping the last good rules"); }
    }
    return rules;
  };
}

/** Called once at server start. Returns the unsubscribe. */
export function startBoardHooks(path = hooksFilePath()) {
  const rules = createRuleSource(path);
  const runner = createHookRunner();
  return subscribeAllCompanyLiveEvents(ev => {
    try { runner.dispatch(rules(), ev); } catch (err) { logger.warn({ err }, "board hook dispatch failed"); }
  });
}
