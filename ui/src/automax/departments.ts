// automax patch: departments and guidance lines on the org chart (automax docs/ORG.md).
// automax agents/company.toml is the source of truth; scripts/paperclip-company writes each agent's
// metadata.automax = { department: {key, name, head, color, icon, order, about} | null,
//                      guidance: [{kind, label, color, icon, to, toId, note}] }.
// Pure: grouping, trees and edge geometry, so the chart component only measures and paints.
import type { Agent } from "@paperclipai/shared";
import type { OrgNode } from "@/api/agents";

export interface DepartmentInfo {
  key: string;
  name: string;
  head: string;
  color: string;
  icon: string;
  order: number;
  about: string;
}

export interface GuidanceEntry {
  kind: string;
  label: string;
  color: string;
  icon: string;
  to: string;
  toId?: string | null;
  note?: string;
}

export interface AutomaxOrgMeta {
  department: DepartmentInfo | null;
  guidance: GuidanceEntry[];
}

export interface DeptTreeNode {
  id: string;
  name: string;
  children: DeptTreeNode[];
}

export interface Department extends DepartmentInfo {
  roots: DeptTreeNode[];
  memberIds: string[];
}

export interface GuidanceEdge {
  key: string;
  fromId: string;
  toId: string;
  kind: string;
  label: string;
  color: string;
  icon: string;
  note: string;
  crossesDepartment: boolean;
}

export interface GuidanceKind {
  kind: string;
  label: string;
  color: string;
  icon: string;
  count: number;
}

export interface DepartmentLayout {
  departments: Department[];
  edges: GuidanceEdge[];
  kinds: GuidanceKind[];
  departmentOf: Map<string, string>;
}

export const UNASSIGNED: DepartmentInfo = {
  key: "_unassigned", name: "Unassigned", head: "", color: "#64748b", icon: "inbox", order: 1e9,
  about: "no department in company.toml",
};

/** The fork order of kinds in the legend; unknown kinds follow alphabetically. */
const KIND_ORDER = ["reviews", "approves", "consults", "feeds-into"];

export function readOrgMeta(agent: Pick<Agent, "metadata"> | undefined | null): AutomaxOrgMeta | null {
  const raw = (agent?.metadata as { automax?: unknown } | null | undefined)?.automax;
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<AutomaxOrgMeta>;
  return {
    department: value.department && typeof value.department === "object" && value.department.key ? value.department : null,
    guidance: Array.isArray(value.guidance) ? value.guidance.filter(g => g && g.kind && g.to) : [],
  };
}

/** True once the company sync has written departments: the hook that swaps the chart. */
export function hasDepartments(agents: ReadonlyArray<Pick<Agent, "metadata">> | undefined | null): boolean {
  return !!agents?.some(agent => readOrgMeta(agent)?.department);
}

function flattenTree(nodes: OrgNode[], parent: string | null, out: Map<string, { node: OrgNode; parent: string | null }>) {
  for (const node of nodes) {
    out.set(node.id, { node, parent });
    flattenTree(node.reports ?? [], node.id, out);
  }
}

/** Departments side by side (by order), each with its own reporting tree; floaters go to Unassigned. */
export function layoutDepartments(orgTree: OrgNode[], agents: ReadonlyArray<Agent>): DepartmentLayout {
  const visible = new Map<string, { node: OrgNode; parent: string | null }>();
  flattenTree(orgTree, null, visible);
  const agentById = new Map(agents.map(agent => [agent.id, agent]));
  const idByName = new Map(agents.map(agent => [agent.name, agent.id]));

  const infos = new Map<string, DepartmentInfo>();
  const departmentOf = new Map<string, string>();
  for (const id of visible.keys()) {
    const dept = readOrgMeta(agentById.get(id))?.department;
    const info = dept ?? UNASSIGNED;
    if (!infos.has(info.key)) infos.set(info.key, info);
    departmentOf.set(id, info.key);
  }

  const departments: Department[] = [...infos.values()]
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.name.localeCompare(b.name))
    .map(info => ({ ...info, roots: [], memberIds: [] }));
  const byKey = new Map(departments.map(dept => [dept.key, dept]));

  const build = (id: string): DeptTreeNode => {
    const { node } = visible.get(id)!;
    const dept = departmentOf.get(id);
    return {
      id, name: node.name,
      children: (node.reports ?? []).filter(child => departmentOf.get(child.id) === dept).map(child => build(child.id)),
    };
  };
  for (const [id, { parent }] of visible) {
    const dept = byKey.get(departmentOf.get(id)!)!;
    dept.memberIds.push(id);
    // A root: no boss, or a boss in another department (its reporting line then crosses boxes, drawn as a chip).
    if (!parent || departmentOf.get(parent) !== dept.key) dept.roots.push(build(id));
  }
  for (const dept of departments) {
    // The head first, then the rest in org order.
    dept.roots.sort((a, b) => Number(b.name === dept.head) - Number(a.name === dept.head));
  }

  const edges: GuidanceEdge[] = [];
  const seen = new Set<string>();
  for (const [fromId] of visible) {
    for (const g of readOrgMeta(agentById.get(fromId))?.guidance ?? []) {
      const toId = g.toId && visible.has(g.toId) ? g.toId : idByName.get(g.to);
      if (!toId || !visible.has(toId) || toId === fromId) continue;
      const key = `${fromId}:${g.kind}:${toId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        key, fromId, toId, kind: g.kind, label: g.label || g.kind.replace(/-/g, " "), color: g.color || "#64748b",
        icon: g.icon || "spline", note: g.note ?? "", crossesDepartment: departmentOf.get(fromId) !== departmentOf.get(toId),
      });
    }
  }

  const kindMap = new Map<string, GuidanceKind>();
  for (const edge of edges) {
    const cur = kindMap.get(edge.kind) ?? { kind: edge.kind, label: edge.label, color: edge.color, icon: edge.icon, count: 0 };
    cur.count += 1;
    kindMap.set(edge.kind, cur);
  }
  const rank = (kind: string) => { const i = KIND_ORDER.indexOf(kind); return i < 0 ? KIND_ORDER.length : i; };
  const kinds = [...kindMap.values()].sort((a, b) => rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind));

  return { departments: departments.filter(dept => dept.memberIds.length > 0), edges, kinds, departmentOf };
}

export interface Rect { left: number; top: number; width: number; height: number }

/**
 * A dashed guidance curve from card a to card b, in the chart's own coordinates.
 * Cards side by side (different columns): right edge to left edge with a horizontal S.
 * Cards in one column (a tree, or stacked departments on a phone): both ends on the right, bulging out by
 * `lane` steps so parallel edges stay apart. Returns the path and where its kind icon sits.
 */
export function guidePath(a: Rect, b: Rect, lane = 0): { d: string; mid: { x: number; y: number } } {
  const ay = a.top + a.height / 2 + (lane % 3 - 1) * 4;
  const by = b.top + b.height / 2 + (lane % 3 - 1) * 4;
  const aRight = a.left + a.width, bRight = b.left + b.width;
  const gap = 8;
  if (b.left >= aRight + gap || a.left >= bRight + gap) {
    const forward = b.left >= aRight + gap;
    const x1 = forward ? aRight : a.left;
    const x2 = forward ? b.left : bRight;
    const dx = (x2 - x1) / 2;
    return { d: `M ${x1} ${ay} C ${x1 + dx} ${ay}, ${x2 - dx} ${by}, ${x2} ${by}`, mid: { x: (x1 + x2) / 2, y: (ay + by) / 2 } };
  }
  const bulge = Math.max(aRight, bRight) + 14 + lane * 7 + Math.min(40, Math.abs(by - ay) / 12);
  return {
    d: `M ${aRight} ${ay} C ${bulge} ${ay}, ${bulge} ${by}, ${bRight} ${by}`,
    mid: { x: bulge - (bulge - Math.max(aRight, bRight)) / 4, y: (ay + by) / 2 },
  };
}

export const GUIDANCE_OFF_KEY = "automax.guidance.off";

export function readHiddenKinds(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(GUIDANCE_OFF_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function writeHiddenKinds(kinds: Set<string>) {
  try { localStorage.setItem(GUIDANCE_OFF_KEY, JSON.stringify([...kinds])); } catch { /* private mode */ }
}

/** Edges that touch the focused agent (hover or tap); everything else fades. */
export function edgesTouching(edges: GuidanceEdge[], id: string | null): Set<string> {
  return new Set(id ? edges.filter(edge => edge.fromId === id || edge.toId === id).map(edge => edge.key) : []);
}
