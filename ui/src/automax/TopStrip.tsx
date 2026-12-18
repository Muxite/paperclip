// automax patch: one dense row of live company facts in every page header: who is running
// (avatars, pulsing), Needs You, agents in error, blocked / in-progress tasks, today's spend and
// tokens, and the month's spend. Each chip links to the page that explains it. Reads queries
// other pages already cache (live runs, dashboard, attention summary) plus one cost read.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Ban, Cpu, Hand, Play, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { attentionApi } from "@/api/attention";
import { costsApi } from "@/api/costs";
import { dashboardApi } from "@/api/dashboard";
import { heartbeatsApi } from "@/api/heartbeats";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useCompany } from "@/context/CompanyContext";
import { Link } from "@/lib/router";
import { queryKeys } from "@/lib/queryKeys";
import { DensityButton } from "./DensityButton";
import { automaxPatch } from "./runner";
import { formatCost, formatTokens } from "./summaries";

const POLL = { staleTime: 15_000, refetchInterval: 30_000, refetchIntervalInBackground: false } as const;

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function Stat({ to, color, title, children, className }: { to: string; color: string; title: string; children: ReactNode; className?: string }) {
  return <Link to={to} title={title} aria-label={title} className={`ax-stat ${className ?? ""}`}
    style={{ color: `color-mix(in oklab, ${color} 72%, var(--foreground))`, borderColor: `${color}77`, background: `${color}1f` }}>{children}</Link>;
}

/** Header right side: the live strip, then the text-size button. */
export function AxTopStrip({ compact = false }: { compact?: boolean }) {
  if (!automaxPatch()) return null;
  return <><TopStrip compact={compact} /><DensityButton /></>;
}

function TopStrip({ compact }: { compact: boolean }) {
  const { selectedCompanyId: companyId } = useCompany();
  const enabled = !!companyId;
  const { data: live } = useQuery({ queryKey: queryKeys.liveRuns(companyId ?? ""), queryFn: () => heartbeatsApi.liveRunsForCompany(companyId!), enabled, ...POLL });
  const { data: dash } = useQuery({ queryKey: queryKeys.dashboard(companyId ?? ""), queryFn: () => dashboardApi.summary(companyId!), enabled, ...POLL });
  const { data: attention } = useQuery({ queryKey: ["automax", "attention-summary", companyId ?? ""], queryFn: () => attentionApi.summary(companyId!), enabled, ...POLL });
  const today = startOfToday();
  const { data: byAgent } = useQuery({
    queryKey: ["automax", "cost-today", companyId ?? "", today.slice(0, 10)],
    queryFn: () => costsApi.byAgent(companyId!, today),
    enabled, staleTime: 60_000, refetchInterval: 120_000,
  });
  if (!companyId) return null;
  const running = (live ?? []).filter(run => run.status === "running" || run.status === "queued");
  const seen = new Set<string>();
  const faces = running.filter(run => !seen.has(run.agentId) && seen.add(run.agentId)).slice(0, compact ? 2 : 5);
  const rows = (byAgent ?? []) as Array<{ costCents?: number; inputTokens?: number; outputTokens?: number }>;
  const todayCents = rows.reduce((sum, row) => sum + (row.costCents ?? 0), 0);
  const todayTokens = rows.reduce((sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0), 0);
  const needs = attention?.deskBadgeCount ?? 0;
  const errors = dash?.agents.error ?? 0;
  const blocked = dash?.tasks.blocked ?? 0;
  return <div className="ax-topstrip" data-automax="top-strip">
    <Stat to="/agents" color={running.length ? "#22c55e" : "#64748b"} title={`${running.length} agent runs live`}>
      <span className={running.length ? "ax-pulse" : ""} /><Zap className="size-[1em]" />{running.length}
      {faces.map(run => <AgentAvatar key={run.agentId} appearance={run.agentAppearance ?? undefined} name={run.agentName} size={16} className="ax-face" />)}
    </Stat>
    {needs ? <Stat to="/decisions" color="#a78bfa" title={`${needs} waiting on you`}><Hand className="size-[1em]" />{needs}</Stat> : null}
    {errors ? <Stat to="/agents" color="#ef4444" title={`${errors} agents in error`}><AlertTriangle className="size-[1em]" />{errors}</Stat> : null}
    {blocked ? <Stat to="/issues" color="#f97316" title={`${blocked} tasks blocked`}><Ban className="size-[1em]" />{blocked}</Stat> : null}
    {dash?.tasks.inProgress ? <Stat to="/issues" color="#38bdf8" title={`${dash.tasks.inProgress} tasks in progress, ${dash.tasks.open} open`} className="ax-wide">
      <Play className="size-[1em]" />{dash.tasks.inProgress}<span className="opacity-70">/{dash.tasks.open}</span></Stat> : null}
    {todayTokens || todayCents ? <Stat to="/activity/costs" color="#2dd4bf" title={`Today: ${formatCost(todayCents) || "$0"}, ${todayTokens.toLocaleString()} tokens`}>
      {formatCost(todayCents) || "$0"}<Cpu className="size-[1em]" />{formatTokens(todayTokens)}</Stat> : null}
    {dash?.costs.monthSpendCents ? <Stat to="/activity/costs" color="#eab308" title={`This month: ${formatCost(dash.costs.monthSpendCents)}${dash.costs.monthBudgetCents ? ` of ${formatCost(dash.costs.monthBudgetCents)}` : ""}`} className="ax-wide">
      mo {formatCost(dash.costs.monthSpendCents)}</Stat> : null}
  </div>;
}
