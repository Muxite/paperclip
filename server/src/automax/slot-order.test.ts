// automax (AUT-755): the order a free host slot is offered in. Pure rule; the queue path is in queue-slot-order.db.test.ts.
import { describe, expect, it } from "vitest";
import { orderAgentsForFreeSlot, slotUrgency } from "./slot-order.js";

const HOUR = 60 * 60_000;
const now = new Date("2026-12-28T10:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("slot urgency (AUT-755)", () => {
  it("is the priority rank, less one per full hour waited", () => {
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(0) }, now)).toBe(3);
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(HOUR - 1) }, now)).toBe(3);
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(2.5 * HOUR) }, now)).toBe(1);
    expect(slotUrgency({ priorityRank: 0, createdAt: ago(5 * HOUR) }, now)).toBe(-5);
  });
});

describe("agent order for a free slot (AUT-755)", () => {
  const run = (agentId: string, priorityRank: number, createdAt: Date, ready = true) => ({ agentId, ready, priorityRank, createdAt });

  it("puts a critical run before a medium one that has waited under an hour", () => {
    expect(orderAgentsForFreeSlot([
      run("medium-waiting", 2, ago(30 * 60_000)),
      run("critical-new", 0, ago(1000)),
    ], now)).toEqual(["critical-new", "medium-waiting"]);
  });

  it("lets a medium run that has waited over two hours outrank a fresh critical one (aging)", () => {
    expect(orderAgentsForFreeSlot([
      run("critical-new", 0, ago(1000)),
      run("medium-aged", 2, ago(2.5 * HOUR)),
    ], now)).toEqual(["medium-aged", "critical-new"]);
  });

  it("lets a low run that has waited long enough tie with a fresh high one, then the older goes first", () => {
    expect(orderAgentsForFreeSlot([run("high-fresh", 1, ago(1000)), run("low-aged", 3, ago(2.5 * HOUR))], now))
      .toEqual(["low-aged", "high-fresh"]);
    expect(orderAgentsForFreeSlot([run("high-fresh", 1, ago(1000)), run("low-young", 3, ago(1.5 * HOUR))], now))
      .toEqual(["high-fresh", "low-young"]);
  });

  it("ranks an agent by its best ready run, not its worst", () => {
    expect(orderAgentsForFreeSlot([
      run("a", 3, ago(0)), run("a", 0, ago(0)), // a's best is critical
      run("b", 1, ago(0)),
    ], now)).toEqual(["a", "b"]);
  });

  it("puts agents with no ready run last, and ignores their not-ready runs when ranking the ready ones", () => {
    expect(orderAgentsForFreeSlot([
      run("blocked-critical", 0, ago(HOUR * 10), false),
      run("medium", 2, ago(1000)),
    ], now)).toEqual(["medium", "blocked-critical"]);
  });

  it("breaks an urgency tie by the older run, then by agent id", () => {
    expect(orderAgentsForFreeSlot([run("newer", 2, ago(1000)), run("older", 2, ago(2000))], now))
      .toEqual(["older", "newer"]);
    expect(orderAgentsForFreeSlot([run("zed", 2, ago(1000)), run("alpha", 2, ago(1000))], now))
      .toEqual(["alpha", "zed"]);
  });
});
