import { describe, expect, it } from "vitest";
import type { Agent } from "@paperclipai/shared";
import type { OrgNode } from "@/api/agents";
import { edgesTouching, guidePath, hasDepartments, layoutDepartments, readOrgMeta } from "./departments";

const dept = (key: string, head: string, order: number) => ({ key, name: key.toUpperCase(), head, color: "#123456", icon: "cog", order, about: "" });
const OPS = dept("ops", "vision", 1);
const W = dept("w", "ideas", 2);

function agent(id: string, department: ReturnType<typeof dept> | null, guidance: unknown[] = [], extra: Record<string, unknown> = {}): Agent {
  return { id, name: id, metadata: department || guidance.length ? { ...extra, automax: { department, guidance } } : null } as unknown as Agent;
}
const node = (id: string, reports: OrgNode[] = []): OrgNode => ({ id, name: id, role: "general", status: "idle", reports });

const tree: OrgNode[] = [
  node("vision", [node("keeper", [node("clerk")])]),
  node("ideas", [node("lead", [node("maker"), node("muse")])]),
  node("floater"),
];
const agents = [
  agent("vision", OPS, [{ kind: "approves", label: "approves", color: "#eab308", icon: "stamp", to: "ideas", toId: "ideas" }]),
  agent("keeper", OPS), agent("clerk", OPS, [{ kind: "feeds-into", label: "feeds into", color: "#a855f7", icon: "arrow-right", to: "keeper" }]),
  agent("ideas", W, [{ kind: "approves", label: "approves", color: "#eab308", icon: "stamp", to: "lead", toId: "lead" }]),
  agent("lead", W), agent("maker", W),
  agent("muse", OPS, [{ kind: "consults", label: "consults", color: "#06b6d4", icon: "message-circle", to: "lead" },
    { kind: "consults", label: "consults", color: "#06b6d4", icon: "message-circle", to: "ghost" }], { museInvitation: {} }),
  agent("floater", null),
];

describe("automax departments", () => {
  it("groups the reporting tree into ordered departments with an Unassigned box", () => {
    const layout = layoutDepartments(tree, agents);
    expect(layout.departments.map(d => d.key)).toEqual(["ops", "w", "_unassigned"]);
    const ops = layout.departments[0]!;
    expect(ops.roots.map(r => r.name)).toEqual(["vision", "muse"]); // muse's boss is in another department
    expect(ops.roots[0]!.children[0]!.children.map(c => c.name)).toEqual(["clerk"]);
    const w = layout.departments[1]!;
    expect(w.roots[0]!.children[0]!.children.map(c => c.name)).toEqual(["maker"]); // muse left out of lead's subtree
    expect(layout.departments[2]!.memberIds).toEqual(["floater"]);
  });

  it("resolves guidance by id, then name, and drops edges to agents not on the chart", () => {
    const layout = layoutDepartments(tree, agents);
    expect(layout.edges.map(e => e.key)).toEqual(["vision:approves:ideas", "clerk:feeds-into:keeper", "ideas:approves:lead", "muse:consults:lead"]);
    expect(layout.edges.find(e => e.fromId === "vision")!.crossesDepartment).toBe(true);
    expect(layout.edges.find(e => e.fromId === "clerk")!.crossesDepartment).toBe(false);
    expect(layout.kinds.map(k => [k.kind, k.count])).toEqual([["approves", 2], ["consults", 1], ["feeds-into", 1]]);
  });

  it("hides edges whose ends are filtered out of the tree", () => {
    const layout = layoutDepartments([node("vision", [node("keeper")])], agents);
    expect(layout.edges).toEqual([]);
    expect(layout.departments.map(d => d.key)).toEqual(["ops"]);
  });

  it("only switches the chart once departments are synced", () => {
    expect(hasDepartments([agent("a", null)])).toBe(false);
    expect(hasDepartments(agents)).toBe(true);
    expect(readOrgMeta({ metadata: { automax: { department: null, guidance: "bad" } } } as never)).toEqual({ department: null, guidance: [] });
  });

  it("draws side-by-side cards edge to edge and stacked cards as a right-hand bulge", () => {
    const a = { left: 0, top: 0, width: 100, height: 40 };
    const right = guidePath(a, { left: 300, top: 100, width: 100, height: 40 }, 1);
    expect(right.d).toBe("M 100 20 C 200 20, 200 120, 300 120");
    const left = guidePath({ left: 300, top: 0, width: 100, height: 40 }, a, 1);
    expect(left.d.startsWith("M 300 20")).toBe(true);
    const below = guidePath(a, { left: 20, top: 200, width: 80, height: 40 }, 0);
    expect(below.d).toMatch(/^M 100 16 C (\d+(\.\d+)?) 16, \1 216, 100 216$/);
    const wider = guidePath(a, { left: 20, top: 200, width: 80, height: 40 }, 2);
    expect(Number(wider.d.split(" ")[4])).toBeGreaterThan(Number(below.d.split(" ")[4]));
  });

  it("highlights only the focused agent's edges", () => {
    const { edges } = layoutDepartments(tree, agents);
    expect([...edgesTouching(edges, "lead")].sort()).toEqual(["ideas:approves:lead", "muse:consults:lead"]);
    expect(edgesTouching(edges, null).size).toBe(0);
  });
});
