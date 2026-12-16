import { afterEach, describe, expect, it, vi } from "vitest";
import { formatCost, formatTokens, loadSummary, setSummaryFetch, type AxIssueSummary } from "./summaries";

const summary = (issueId: string): AxIssueSummary => ({ issueId, assigneeAgentId: null, projectId: null, costCents: 12, tokens: 0, commentCount: 2, lastComment: null });

describe("issue summary batcher", () => {
  afterEach(() => vi.useRealTimers());

  it("sends ids asked for together as one request per company", async () => {
    const calls: string[][] = [];
    setSummaryFetch(async (_company, ids) => { calls.push(ids); return ids.filter(id => id !== "gone").map(summary); });
    const [a, b, again, gone] = await Promise.all([loadSummary("c", "a"), loadSummary("c", "b"), loadSummary("c", "a"), loadSummary("c", "gone")]);
    expect(calls).toEqual([["a", "b", "gone"]]);
    expect(a?.issueId).toBe("a");
    expect(b?.issueId).toBe("b");
    expect(again?.issueId).toBe("a");
    expect(gone).toBeNull();
  });

  it("fails every waiter in a failed batch", async () => {
    setSummaryFetch(async () => { throw new Error("down"); });
    await expect(loadSummary("c", "x")).rejects.toThrow("down");
  });

  it("formats cents as short dollars", () => {
    expect(formatCost(0)).toBe("");
    expect(formatCost(0.5)).toBe("<$.01");
    expect(formatCost(42)).toBe("$.42");
    expect(formatCost(1234)).toBe("$12");
    expect(formatCost(250000)).toBe("$2.5k");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(48_200)).toBe("48k");
    expect(formatTokens(3_000_000)).toBe("3M");
  });
});
