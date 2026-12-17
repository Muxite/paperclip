import { describe, expect, it } from "vitest";
import { MAX_VERSIONS, SketchStore, dueForCheckpoint, memoryBackend, pruneVersions, type SketchRecord, type VersionRecord } from "./store";

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 17, 12);

const v = (id: string, minsAgo: number, reason: VersionRecord["reason"] = "auto"): VersionRecord =>
  ({ id, sketchId: "s", at: NOW - minsAgo * MIN, reason, rev: minsAgo, count: 1, panels: 0, scene: "{}" });

const sketch = (id: string, updatedAt: number, scene = "{}", rev = 1): SketchRecord =>
  ({ id, name: id, preset: "reel", createdAt: 0, updatedAt, rev, count: 1, panels: 0, scene });

describe("pruneVersions", () => {
  it("keeps the last half hour whole, then thins autosaves", () => {
    const versions = [v("a", 1), v("b", 2), v("c", 29), v("d", 41), v("e", 42), v("f", 61), v("g", 25 * 60 + 10), v("h", 25 * 60 + 20)];
    const drop = pruneVersions(versions, NOW);
    // d/e share a 10-minute bucket; g/h share an hour bucket; newest of each stays.
    expect(drop.sort()).toEqual(["e", "h"]);
    expect(drop).not.toContain("a");
    expect(drop).not.toContain("c");
    expect(drop).not.toContain("f");
  });

  it("keeps named snapshots that autosaves would thin", () => {
    const drop = pruneVersions([v("x", 41, "attached"), v("y", 42, "before-clear"), v("z", 43)], NOW);
    expect(drop).toEqual([]);
  });

  it("caps the list, dropping old autosaves before named snapshots", () => {
    const many = Array.from({ length: MAX_VERSIONS + 5 }, (_, i) => v(`n${i}`, i * 0.1));
    const named = v("keep", 10_000, "attached");
    const drop = pruneVersions([...many, named], NOW);
    expect(drop).toHaveLength(6);
    expect(drop).not.toContain("keep");
    expect(drop).toContain(`n${MAX_VERSIONS + 4}`);
  });
});

describe("dueForCheckpoint", () => {
  it("snapshots changed work at most once a minute", () => {
    expect(dueForCheckpoint(undefined, 1, NOW)).toBe(true);
    expect(dueForCheckpoint({ at: NOW - 30_000, rev: 1 }, 2, NOW)).toBe(false);
    expect(dueForCheckpoint({ at: NOW - 61_000, rev: 1 }, 2, NOW)).toBe(true);
    expect(dueForCheckpoint({ at: NOW - 600_000, rev: 2 }, 2, NOW)).toBe(false);
  });
});

describe("SketchStore", () => {
  it("lists newest first and keeps versions per sketch", async () => {
    const store = new SketchStore(memoryBackend());
    await store.save(sketch("old", 1));
    await store.save(sketch("new", 2));
    expect((await store.list()).map(s => s.id)).toEqual(["new", "old"]);
    expect(await store.snapshot(sketch("new", 2, "A", 1), "auto", NOW)).not.toBeNull();
    // Same state again: no duplicate, but a named reason replaces "auto".
    expect(await store.snapshot(sketch("new", 2, "A", 1), "attached", NOW + 1)).toBeNull();
    await store.snapshot(sketch("new", 3, "B", 2), "auto", NOW + 2);
    const versions = await store.versions("new");
    expect(versions.map(x => [x.scene, x.reason])).toEqual([["B", "auto"], ["A", "attached"]]);
    expect(await store.versions("old")).toEqual([]);
  });

  it("removes a sketch with its versions", async () => {
    const store = new SketchStore(memoryBackend());
    await store.save(sketch("a", 1));
    await store.snapshot(sketch("a", 1, "x"), "auto", NOW);
    await store.remove(["a"]);
    expect(await store.list()).toEqual([]);
    expect(await store.versions("a")).toEqual([]);
  });
});
