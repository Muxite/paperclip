import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preciseAge, preciseAgo, staleness } from "./age";

const NOW = new Date("2026-12-17T12:00:00Z").getTime();
const ago = (s: number) => new Date(NOW - s * 1000);

describe("preciseAge", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  it("formats compact precise ages", () => {
    expect(preciseAge(ago(30))).toBe("now");
    expect(preciseAge(ago(45 * 60))).toBe("45m");
    expect(preciseAge(ago(14 * 3600))).toBe("14h");
    expect(preciseAge(ago(28 * 3600))).toBe("1d4h");
    expect(preciseAge(ago(48 * 3600))).toBe("2d");
    expect(preciseAge(ago(23 * 86400))).toBe("3w2d");
    expect(preciseAge(ago(130 * 86400))).toBe("4mo1w");
    expect(preciseAge(null)).toBe("");
  });
  it("keeps the upstream ago shape", () => {
    expect(preciseAgo(ago(10))).toBe("just now");
    expect(preciseAgo(ago(30 * 3600))).toBe("1d6h ago");
  });
  it("flags stale work by status", () => {
    expect(staleness("in_progress", ago(2 * 3600))).toBeNull();
    expect(staleness("in_progress", ago(14 * 3600))).toMatchObject({ level: "amber", age: "14h" });
    expect(staleness("in_progress", ago(30 * 3600))?.level).toBe("red");
    expect(staleness("done", ago(90 * 86400))).toBeNull();
    expect(staleness("in_review", ago(14 * 3600))?.level).toBe("amber");
  });
});
