// automax patch: the org chart as departments side by side (automax docs/ORG.md). Each department is a
// coloured box with its own reporting tree (solid lines); guidance lines (reviews, consults, approves,
// feeds into, ...) are dashed coloured curves on top that may cross boxes. Hover or tap a card to light
// only its lines; the legend toggles each kind. Dense on purpose: name, model, live run and every line as
// a chip, so a phone reads it without lines at all. Swapped in by one line in pages/OrgChart.tsx.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Agent } from "@paperclipai/shared";
import {
  ArrowRight, Clapperboard, Cog, Crown, Hammer, Inbox, MessageCircle, Radio, ShieldCheck, Spline, Stamp, Users,
  type LucideIcon,
} from "lucide-react";
import { Link } from "@/lib/router";
import type { OrgNode } from "@/api/agents";
import { agentUrl } from "@/lib/utils";
import { composerDefaultModel } from "@/components/task-chat/composer-run-settings";
import { agentDisplayAdapterType } from "@/adapters/adapter-display-registry";
import { AgentNameChip, shortModel } from "./agentIdentity";
import { AxAgentFacts } from "./agentFacts";
import {
  edgesTouching, guidePath, layoutDepartments, readHiddenKinds, writeHiddenKinds,
  type DeptTreeNode, type GuidanceEdge, type Rect,
} from "./departments";

const ICONS: Record<string, LucideIcon> = {
  cog: Cog, hammer: Hammer, clapperboard: Clapperboard, radio: Radio, users: Users, inbox: Inbox,
  "shield-check": ShieldCheck, "message-circle": MessageCircle, stamp: Stamp, "arrow-right": ArrowRight, spline: Spline,
};
const iconFor = (name: string): LucideIcon => ICONS[name] ?? Spline;

const STATUS_COLOR: Record<string, string> = {
  running: "#22c55e", idle: "#38bdf8", active: "#38bdf8", paused: "#f59e0b", error: "#ef4444", terminated: "#64748b",
  pending_approval: "#a855f7",
};

export interface DepartmentChartProps {
  orgTree: OrgNode[];
  agents: Agent[];
  matchingAgentIds?: ReadonlySet<string>;
}

export function DepartmentChart({ orgTree, agents, matchingAgentIds }: DepartmentChartProps) {
  const layout = useMemo(() => layoutDepartments(orgTree, agents), [orgTree, agents]);
  const agentById = useMemo(() => new Map(agents.map(agent => [agent.id, agent])), [agents]);
  const [hidden, setHidden] = useState<Set<string>>(() => readHiddenKinds());
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const focusId = hoverId ?? pinnedId;
  const lit = useMemo(() => edgesTouching(layout.edges, focusId), [layout.edges, focusId]);
  const shown = useMemo(() => layout.edges.filter(edge => !hidden.has(edge.kind)), [layout.edges, hidden]);

  const toggleKind = useCallback((kind: string) => {
    setHidden(previous => {
      const next = new Set(previous);
      if (next.has(kind)) next.delete(kind); else next.add(kind);
      writeHiddenKinds(next);
      return next;
    });
  }, []);

  // ---- measure cards, then draw the guidance curves in the same coordinates
  const surfaceRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const [rects, setRects] = useState<Map<string, Rect>>(new Map());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const measure = useCallback(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const origin = surface.getBoundingClientRect();
    const next = new Map<string, Rect>();
    for (const [id, el] of cardRefs.current) {
      const r = el.getBoundingClientRect();
      next.set(id, { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height });
    }
    setRects(next);
    setSize({ width: surface.scrollWidth, height: surface.scrollHeight });
  }, []);
  useLayoutEffect(() => { measure(); }, [measure, layout, hidden]);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); });
    observer.observe(surface);
    for (const el of cardRefs.current.values()) observer.observe(el);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [measure, layout]);

  const setCardRef = useCallback((id: string) => (el: HTMLElement | null) => {
    if (el) cardRefs.current.set(id, el); else cardRefs.current.delete(id);
  }, []);

  const incoming = useMemo(() => {
    const map = new Map<string, GuidanceEdge[]>();
    for (const edge of layout.edges) map.set(edge.toId, [...(map.get(edge.toId) ?? []), edge]);
    return map;
  }, [layout.edges]);
  const outgoing = useMemo(() => {
    const map = new Map<string, GuidanceEdge[]>();
    for (const edge of layout.edges) map.set(edge.fromId, [...(map.get(edge.fromId) ?? []), edge]);
    return map;
  }, [layout.edges]);
  const nameOf = (id: string) => agentById.get(id)?.name ?? id;

  const renderNode = (node: DeptTreeNode, deptHead: string, depth: number): ReactNode => {
    const agent = agentById.get(node.id);
    const adapterType = agent ? agentDisplayAdapterType(agent) : undefined;
    const model = shortModel(agent ? composerDefaultModel(agent) : "");
    const status = agent?.status ?? "idle";
    const boss = agent?.reportsTo ? agentById.get(agent.reportsTo) : undefined;
    const crossBoss = depth === 0 && boss && layout.departmentOf.get(boss.id) !== layout.departmentOf.get(node.id) ? boss : undefined;
    const outs = (outgoing.get(node.id) ?? []).filter(edge => !hidden.has(edge.kind));
    const ins = (incoming.get(node.id) ?? []).filter(edge => !hidden.has(edge.kind));
    const focused = focusId === node.id;
    const dim = (matchingAgentIds && !matchingAgentIds.has(node.id)) || (focusId && !focused && !layout.edges.some(edge =>
      lit.has(edge.key) && (edge.fromId === node.id || edge.toId === node.id)));
    return (
      <li key={node.id} className="ax-org-node">
        <div
          ref={setCardRef(node.id)}
          data-org-card
          data-ax-focus={focused || undefined}
          data-ax-dim={dim || undefined}
          className="ax-org-card"
          onMouseEnter={() => setHoverId(node.id)}
          onMouseLeave={() => setHoverId(current => (current === node.id ? null : current))}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("a")) return;
            setPinnedId(current => (current === node.id ? null : node.id));
          }}
        >
          <div className="ax-org-card-head">
            <span className="ax-dot" style={{ background: STATUS_COLOR[status] ?? "#94a3b8" }} title={status.replace(/_/g, " ")} />
            {node.name === deptHead ? <Crown className="ax-org-crown" aria-label="department head" /> : null}
            <Link to={agent ? agentUrl(agent) : `/agents/${node.id}`} className="ax-org-name" title={`Open ${node.name}`}>
              <AgentNameChip name={node.name} adapterType={adapterType} />
            </Link>
            {model ? <span className="ax-org-model">{model}</span> : null}
            {status !== "idle" && status !== "active" ? <span className="ax-org-status" style={{ color: STATUS_COLOR[status] }}>{status.replace(/_/g, " ")}</span> : null}
            {agent ? <AxAgentFacts agent={agent} /> : null}
          </div>
          {agent?.title ? <div className="ax-org-title">{agent.title}</div> : null}
          {crossBoss || outs.length || ins.length ? (
            <div className="ax-org-lines">
              {crossBoss ? <span className="ax-org-line ax-org-line-report" title="reports to (other department)">↑ {crossBoss.name}</span> : null}
              {outs.map(edge => <EdgeChip key={edge.key} edge={edge} other={nameOf(edge.toId)} dir="out" lit={lit.has(edge.key)} />)}
              {ins.map(edge => <EdgeChip key={edge.key} edge={edge} other={nameOf(edge.fromId)} dir="in" lit={lit.has(edge.key)} />)}
            </div>
          ) : null}
        </div>
        {node.children.length ? <ul className="ax-org-children">{node.children.map(child => renderNode(child, deptHead, depth + 1))}</ul> : null}
      </li>
    );
  };

  // The roster page floats its toolbar over the chart: start below it, and pin the legend under it.
  const chartRef = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  useEffect(() => {
    const toolbar = chartRef.current?.closest(".agents-org-surface")?.querySelector<HTMLElement>(".agents-org-toolbar");
    if (!toolbar) return;
    const update = () => setTop(Math.max(0, toolbar.offsetHeight - parseFloat(getComputedStyle(toolbar).paddingBottom || "0") / 2));
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(toolbar);
    return () => observer?.disconnect();
  }, []);

  const lanes = new Map<string, number>();
  return (
    <div ref={chartRef} className="ax-org-chart" data-testid="ax-department-chart" style={{ "--ax-org-top": `${top}px` } as CSSProperties}>
      <div className="ax-org-legend" role="toolbar" aria-label="Org chart lines">
        <span className="ax-org-legend-item ax-org-legend-static" title="solid: who reports to whom, inside a department">
          <svg width="22" height="8" aria-hidden><line x1="1" y1="4" x2="21" y2="4" className="ax-org-legend-solid" /></svg>reports to
        </span>
        {layout.kinds.map(kind => {
          const Icon = iconFor(kind.icon);
          const off = hidden.has(kind.kind);
          return (
            <button key={kind.kind} type="button" className="ax-org-legend-item" aria-pressed={!off} data-off={off || undefined}
              style={{ "--ax-kind": kind.color } as CSSProperties} onClick={() => toggleKind(kind.kind)}
              title={`${off ? "Show" : "Hide"} ${kind.label} lines`}>
              <svg width="22" height="8" aria-hidden><line x1="1" y1="4" x2="21" y2="4" className="ax-org-legend-dash" /></svg>
              <Icon className="size-[1.05em]" aria-hidden />{kind.label}<b>{kind.count}</b>
            </button>
          );
        })}
        {pinnedId ? <button type="button" className="ax-org-legend-item ax-org-legend-clear" onClick={() => setPinnedId(null)}>✕ {nameOf(pinnedId)}</button> : null}
        <span className="ax-org-legend-hint">hover or tap a card to light its lines</span>
      </div>
      <div ref={surfaceRef} className="ax-org-surface" onClick={(event) => { if (event.target === event.currentTarget) setPinnedId(null); }}>
        {layout.departments.map(dept => {
          const Icon = iconFor(dept.icon);
          return (
            <section key={dept.key} className="ax-org-dept" style={{ "--ax-dept": dept.color } as CSSProperties} aria-label={`${dept.name} department`}>
              <header className="ax-org-dept-head">
                <Icon className="ax-org-dept-icon" aria-hidden />
                <span className="ax-org-dept-name">{dept.name}</span>
                <span className="ax-org-dept-count">{dept.memberIds.length}</span>
                {dept.about ? <span className="ax-org-dept-about">{dept.about}</span> : null}
              </header>
              <ul className="ax-org-tree">{dept.roots.map(root => renderNode(root, dept.head, 0))}</ul>
            </section>
          );
        })}
        <svg className="ax-org-guides" width={size.width} height={size.height} aria-hidden>
          <defs>
            {layout.kinds.map(kind => (
              <marker key={kind.kind} id={`ax-arrow-${kind.kind}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L8 4 L0 8 z" fill={kind.color} />
              </marker>
            ))}
          </defs>
          {shown.map(edge => {
            const a = rects.get(edge.fromId), b = rects.get(edge.toId);
            if (!a || !b) return null;
            const laneKey = `${edge.toId}`;
            const lane = lanes.get(laneKey) ?? 0;
            lanes.set(laneKey, lane + 1);
            const { d } = guidePath(a, b, lane);
            const state = focusId ? (lit.has(edge.key) ? "lit" : "faded") : "normal";
            return (
              <path key={edge.key} d={d} className="ax-org-guide" data-state={state} data-kind={edge.kind}
                style={{ stroke: edge.color }} markerEnd={`url(#ax-arrow-${edge.kind})`}>
                <title>{`${nameOf(edge.fromId)} ${edge.label} ${nameOf(edge.toId)}${edge.note ? ` — ${edge.note}` : ""}`}</title>
              </path>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/** "reviews" -> "reviewed by", "feeds into" -> "fed by"; any other label -> "<label> from". */
export function passive(label: string): string {
  const known: Record<string, string> = { reviews: "reviewed by", consults: "consulted by", "consults for": "advised by", approves: "approved by", "feeds into": "fed by" };
  return known[label] ?? `${label} from`;
}

function EdgeChip({ edge, other, dir, lit }: { edge: GuidanceEdge; other: string; dir: "in" | "out"; lit: boolean }) {
  const Icon = iconFor(edge.icon);
  return (
    <span className="ax-org-line" data-dir={dir} data-lit={lit || undefined} style={{ "--ax-kind": edge.color } as CSSProperties}
      title={`${dir === "out" ? `${edge.label} ${other}` : `${other} ${edge.label} this agent`}${edge.note ? ` — ${edge.note}` : ""}`}>
      {dir === "in" ? <span className="ax-org-line-dir">←</span> : null}
      <Icon className="size-[1em] shrink-0" aria-hidden />
      <span className="ax-org-line-kind">{dir === "out" ? edge.label : passive(edge.label)}</span>
      <span className="ax-org-line-other">{other}</span>
    </span>
  );
}
