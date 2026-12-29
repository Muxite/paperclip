// automax (AUT-755): the order a free host slot is offered in. Pure rule; the queue path is in queue-slot-order.db.test.ts.
import { describe, expect, it } from "vitest";
import { dispatchForAgent } from "../services/agent-start-lock.js";
import { beginSlotRound, offerSlotInOrder, orderAgentsForFreeSlot, slotUrgency } from "./slot-order.js";

const HOUR = 60 * 60_000;
const now = new Date("2026-12-28T10:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("slot urgency (AUT-755)", () => {
  it("is the priority rank, less one per full hour waited, and never better than high (AUT-825)", () => {
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(0) }, now)).toBe(3);
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(HOUR - 1) }, now)).toBe(3);
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(2.5 * HOUR) }, now)).toBe(1);
    expect(slotUrgency({ priorityRank: 3, createdAt: ago(5 * HOUR) }, now)).toBe(1);
    expect(slotUrgency({ priorityRank: 1, createdAt: ago(5 * HOUR) }, now)).toBe(1);
    expect(slotUrgency({ priorityRank: 0, createdAt: ago(5 * HOUR) }, now)).toBe(0);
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

  it("a run that only waited long stays behind a critical one, and goes before a younger high one (AUT-825)", () => {
    expect(orderAgentsForFreeSlot([
      run("high-young", 1, ago(60_000)),
      run("low-aged", 3, ago(5 * HOUR)),
      run("critical-new", 0, ago(0)),
    ], now)).toEqual(["critical-new", "low-aged", "high-young"]);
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

describe("offering a slot never waits on a busy agent's pass (AUT-755)", () => {
  // A pass that never finishes: the agent is busy for as long as the test runs.
  function holdAgentBusy(agentId: string) {
    void dispatchForAgent<null, null>(agentId, { request: null, idle: null, merge: request => request,
      run: () => new Promise<{ value: null }>(() => undefined) });
  }

  it("a busy agent is not awaited: the offer reaches the idle agent behind it and returns", async () => {
    holdAgentBusy("slot-order-busy");
    const called: string[] = [];
    const result = await offerSlotInOrder(["slot-order-busy", "slot-order-idle"], {
      dispatch: agentId => {
        called.push(agentId);
        return agentId === "slot-order-busy" ? new Promise<string>(() => undefined) : Promise.resolve("claimed");
      },
      emptyValue: "none",
    });
    expect(called).toEqual(["slot-order-busy", "slot-order-idle"]);
    expect(result).toBe("none");
  });

  it("a busy own agent returns the empty value without waiting for its pass", async () => {
    holdAgentBusy("slot-order-own-busy");
    const result = await offerSlotInOrder(["slot-order-own-busy"], {
      ownAgentId: "slot-order-own-busy",
      dispatch: () => new Promise<string>(() => undefined),
      emptyValue: "none",
    });
    expect(result).toBe("none");
  });

  it("an idle own agent's result is what the offer returns, and an idle agent's failure does not stop the offer", async () => {
    const result = await offerSlotInOrder(["slot-order-failing", "slot-order-own-idle"], {
      ownAgentId: "slot-order-own-idle",
      dispatch: agentId => agentId === "slot-order-failing"
        ? Promise.reject(new Error("claim failed"))
        : Promise.resolve("own-result"),
      emptyValue: "none",
    });
    expect(result).toBe("own-result");
  });
});

describe("a newer round takes over from the one it overtakes (AUT-825)", () => {
  /** One slot, taken at first. A pass claims it when it is free. */
  function host() {
    const state = { free: false, holder: null as string | null, tried: [] as string[] };
    const dispatch = async (agentId: string) => {
      state.tried.push(agentId);
      if (state.free) Object.assign(state, { free: false, holder: agentId });
      return agentId;
    };
    return { state, dispatch };
  }

  it("a slot that comes free halfway goes to the most urgent agent, not to the next one on the old list", async () => {
    const { state, dispatch } = host();
    const order = ["round-critical", "round-medium", "round-low"];
    await offerSlotInOrder(order, { emptyValue: "none", round: beginSlotRound({ everyAgent: true }),
      dispatch: async agentId => {
        const value = await dispatch(agentId);
        // A run ends while the medium agent is tried: its end begins a new round, whose order is still being read.
        if (agentId === "round-medium" && !state.holder) {
          state.free = true;
          const next = beginSlotRound({ everyAgent: true });
          setTimeout(() => void offerSlotInOrder(order, { emptyValue: "none", round: next, dispatch }), 5);
        }
        return value;
      } });
    expect(state.tried).toEqual(["round-critical", "round-medium"]); // the old round did not reach the low agent
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(state.holder).toBe("round-critical");
  });

  it("one company's drain does not stop a round over every agent, and the agents in `always` still get their pass", async () => {
    const { state, dispatch } = host();
    const full = beginSlotRound({ everyAgent: true });
    beginSlotRound({ everyAgent: false });
    expect(full.superseded()).toBe(false);
    beginSlotRound({ everyAgent: true });
    expect(await offerSlotInOrder(["round-listed", "round-own"], { ownAgentId: "round-own", always: ["round-own"],
      emptyValue: "none", round: full, dispatch })).toBe("round-own");
    expect(state.tried).toEqual(["round-own"]);
  });
});

describe("a round that finds the host full stops there (AUT-1235)", () => {
  it("a slot taken by the newer round from the top is not offered again to an agent further down", async () => {
    let state: "open" | "leads-only" | "full" = "open";
    const tried: string[] = [];
    await offerSlotInOrder(["agent-a", "agent-b", "agent-c"], { emptyValue: "none", hostSlots: async () => state,
      dispatch: async agentId => {
        tried.push(agentId);
        if (agentId === "agent-a") state = "full"; // the newer round's pass for A claimed the freed slot
        return agentId;
      } });
    expect(tried).toEqual(["agent-a"]);
  });

  it("when only the shared slots are full, leads are still offered the reserved slot", async () => {
    const tried: string[] = [];
    await offerSlotInOrder(["eng-1", "lead", "eng-2"], { emptyValue: "none", hostSlots: async () => "leads-only",
      leadAgentIds: new Set(["lead"]), dispatch: async agentId => { tried.push(agentId); return agentId; } });
    expect(tried).toEqual(["lead"]);
  });

  it("the agents in `always` still get their pass on a full host", async () => {
    const tried: string[] = [];
    await offerSlotInOrder(["a", "own"], { emptyValue: "none", ownAgentId: "own", always: ["own"], hostSlots: async () => "full",
      dispatch: async agentId => { tried.push(agentId); return agentId; } });
    expect(tried).toEqual(["own"]);
  });
});
