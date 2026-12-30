// automax (AUT-1512): which events start which program, coalescing, and hot reload of the rules file.
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishLiveEvent } from "../services/live-events.js";
import { startBoardHooks, createHookRunner, createRuleSource, eventMatches, parseRules, type HookRule } from "./board-hooks.js";

const runEnded = { type: "heartbeat.run.status", payload: { status: "succeeded" } } as any;
const runStarted = { type: "heartbeat.run.status", payload: { status: "running" } } as any;
const act = (action: string, details?: object) => ({ type: "activity.logged", payload: { action, details } }) as any;

describe("event matching", () => {
  it("matches a run's terminal status and not a start", () => {
    const m = { type: "heartbeat.run.status", status: ["succeeded", "failed"] };
    expect(eventMatches(m, runEnded)).toBe(true);
    expect(eventMatches(m, runStarted)).toBe(false);
  });
  it("matches an activity by action and by details.status", () => {
    const m = { type: "activity.logged", action: ["issue.updated"], status: ["done"] };
    expect(eventMatches(m, act("issue.updated", { status: "done" }))).toBe(true);
    expect(eventMatches(m, act("issue.updated", { status: "todo" }))).toBe(false);
    expect(eventMatches(m, act("issue.created", { status: "done" }))).toBe(false);
  });
  it("matches a quota refusal by error code", () => {
    const m = { type: "heartbeat.run.status", errorCode: ["quota"] };
    expect(eventMatches(m, { type: "heartbeat.run.status", payload: { errorCode: "quota" } } as any)).toBe(true);
    expect(eventMatches(m, runEnded)).toBe(false);
  });
});

describe("rules file", () => {
  it("drops malformed rules", () => {
    expect(parseRules(JSON.stringify({ hooks: [{ name: "a", on: [{ type: "x" }], run: ["/bin/true"] }, { name: "b" }, { name: "c", on: [{ type: "x" }], run: "sh -c x" }] })).map(r => r.name)).toEqual(["a"]);
  });
  it("re-reads when the file changes, keeps last good rules on a broken file, and is empty when absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "bh-")); const f = join(dir, "h.json");
    const get = createRuleSource(f);
    expect(get()).toEqual([]);
    writeFileSync(f, JSON.stringify({ hooks: [{ name: "a", on: [{ type: "x" }], run: ["/bin/true"] }] }));
    expect(get().map(r => r.name)).toEqual(["a"]);
    writeFileSync(f, "{broken"); utimesSync(f, new Date(), new Date(Date.now() + 5000));
    expect(get().map(r => r.name)).toEqual(["a"]);
  });
});

describe("wiring", () => {
  it("a published live event reaches the rules file's program", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bh-")); const f = join(dir, "h.json"); const out = join(dir, "ran");
    writeFileSync(f, JSON.stringify({ hooks: [{ name: "t", on: [{ type: "activity.logged", action: ["approval.created"] }], run: ["/bin/touch", out] }] }));
    const stop = startBoardHooks(f);
    publishLiveEvent({ companyId: "c", type: "activity.logged", payload: { action: "issue.updated" } });
    publishLiveEvent({ companyId: "c", type: "activity.logged", payload: { action: "approval.created" } });
    const { existsSync } = await import("node:fs");
    for (let i = 0; i < 50 && !existsSync(out); i++) await new Promise(r => setTimeout(r, 20));
    stop();
    expect(existsSync(out)).toBe(true);
  });
});

describe("runner", () => {
  const rule: HookRule = { name: "meter", on: [{ type: "heartbeat.run.status", status: ["succeeded"] }], run: ["x"], minIntervalSec: 20 };
  function harness() {
    let t = 1_000_000; const started: string[][] = []; const waits: Array<() => void> = []; const timers: Array<() => void> = [];
    const runner = createHookRunner({
      now: () => t,
      spawner: argv => new Promise(res => { started.push(argv); waits.push(() => res(0)); }),
      setTimer: fn => { timers.push(fn); return 1; },
    });
    const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    return { runner, started, timers, tick: (s: number) => { t += s * 1000; }, finish: async () => { waits.shift()!(); await flush(); } };
  }
  it("starts at once, and ignores events that do not match", () => {
    const h = harness();
    h.runner.dispatch([rule], runStarted);
    expect(h.started).toHaveLength(0);
    h.runner.dispatch([rule], runEnded);
    expect(h.started).toHaveLength(1);
  });
  it("coalesces a burst during a run into one more start after it", async () => {
    const h = harness();
    h.runner.dispatch([rule], runEnded);
    for (let i = 0; i < 50; i++) h.runner.dispatch([rule], runEnded);
    expect(h.started).toHaveLength(1);
    h.tick(30); await h.finish();
    expect(h.started).toHaveLength(2);
    expect(h.runner.counts()).toEqual({ meter: 2 });
  });
  it("holds a start until the minimum interval has passed", async () => {
    const h = harness();
    h.runner.dispatch([rule], runEnded);
    h.tick(5); await h.finish();
    h.runner.dispatch([rule], runEnded);
    expect(h.started).toHaveLength(1);
    expect(h.timers).toHaveLength(1);
    h.tick(20); h.timers[0]!();
    expect(h.started).toHaveLength(2);
  });
  it("starts once more after the follow-up time, and only once", async () => {
    const h = harness();
    const r2: HookRule = { ...rule, followUpSec: 190 };
    h.runner.dispatch([r2], runEnded);
    await h.finish();
    expect(h.timers).toHaveLength(1);
    h.timers[0]!();
    expect(h.started).toHaveLength(2);
    await h.finish();
    expect(h.timers).toHaveLength(1);
  });
  it("survives a failing program", async () => {
    const r = createHookRunner({ spawner: () => Promise.reject(new Error("boom")), now: () => 1 });
    expect(() => r.dispatch([rule], runEnded)).not.toThrow();
    await Promise.resolve();
  });
});
