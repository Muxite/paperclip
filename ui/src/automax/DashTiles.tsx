// automax patch: the dashboard's numbers as one compact metric block, one line per time window
// (now / today / 14d / 7d+month), replacing the four big cards. Tabular numerals, semantic colours,
// inline sparklines only where the shape matters. Every segment links to the page behind it.
import { useQuery } from "@tanstack/react-query";
import type { DashboardSummary } from "@paperclipai/shared";
import { attentionApi } from "@/api/attention";
import { costsApi } from "@/api/costs";
import { heartbeatsApi } from "@/api/heartbeats";
import { Link } from "@/lib/router";
import { queryKeys } from "@/lib/queryKeys";
import { automaxPatch } from "./runner";
import { formatCost, formatTokens } from "./summaries";

function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2 || values.every(v => v === 0)) return null;
  const max = Math.max(...values, 1);
  const step = 100 / (values.length - 1);
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(11 - (v / max) * 10).toFixed(1)}`).join(" ");
  return <svg className="ax-spark-inline" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden>
    <polyline points={points} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
  </svg>;
}

/** One tappable "value label" segment of a metric line. */
function Seg({ to, value, label, color, series, title }: { to: string; value: string | number; label: string; color?: string; series?: number[]; title?: string }) {
  return <Link to={to} className="ax-seg" title={title ?? `${value} ${label}`}>
    <b className="ax-num" style={color ? { color } : undefined}>{value}</b><span>{label}</span>
    {series ? <Spark values={series} color={color ?? "currentColor"} /> : null}
  </Link>;
}

export function AxDashTiles({ summary }: { summary: DashboardSummary }) {
  return automaxPatch() ? <Tiles summary={summary} /> : null;
}

function Tiles({ summary }: { summary: DashboardSummary }) {
  const companyId = summary.companyId;
  const { data: live } = useQuery({ queryKey: queryKeys.liveRuns(companyId), queryFn: () => heartbeatsApi.liveRunsForCompany(companyId), staleTime: 15_000, refetchInterval: 30_000 });
  const { data: attention } = useQuery({ queryKey: ["automax", "attention-summary", companyId], queryFn: () => attentionApi.summary(companyId), staleTime: 15_000, refetchInterval: 30_000 });
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const { data: byAgent } = useQuery({ queryKey: ["automax", "cost-today", companyId, today.toISOString().slice(0, 10)], queryFn: () => costsApi.byAgent(companyId, today.toISOString()), staleTime: 60_000 });
  const days = summary.runActivity ?? [];
  const total = days.map(d => d.total), failed = days.map(d => d.failed), recovered = days.map(d => d.recovered);
  const last7 = days.slice(-7);
  const ok7 = last7.reduce((s, d) => s + d.succeeded, 0), done7 = last7.reduce((s, d) => s + d.succeeded + d.failed, 0);
  const rate = done7 ? Math.round((ok7 / done7) * 100) : null;
  const rateSeries = days.map(d => (d.succeeded + d.failed ? (d.succeeded / (d.succeeded + d.failed)) * 100 : 0));
  const causes: Record<string, number> = {};
  for (const d of days) for (const [code, n] of Object.entries(d.failedByErrorCode ?? {})) causes[code] = (causes[code] ?? 0) + n;
  const topCause = Object.entries(causes).sort((a, b) => b[1] - a[1])[0];
  const rows = (byAgent ?? []) as Array<{ costCents?: number; inputTokens?: number; outputTokens?: number }>;
  const cents = rows.reduce((s, r) => s + (r.costCents ?? 0), 0);
  const tokens = rows.reduce((s, r) => s + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0);
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const liveCount = (live ?? []).filter(r => r.status === "running" || r.status === "queued").length;
  const errors = summary.agents.error;
  const agentsOn = summary.agents.active + summary.agents.running + summary.agents.paused + summary.agents.error;
  const red = (n: number) => (n ? "#ef4444" : undefined);
  return <div className="ax-metrics" data-automax="metric-block">
    <span className="ax-metrics-k">now</span>
    <span className="ax-metrics-v">
      <Seg to="/agents" value={liveCount} label="live" color={liveCount ? "#22c55e" : undefined} />
      <Seg to="/decisions" value={attention?.deskBadgeCount ?? "–"} label="needs you" color="#a78bfa" />
      <Seg to="/issues" value={`${summary.tasks.blocked}/${summary.tasks.open}`} label="blocked/open" color={summary.tasks.blocked ? "#f97316" : undefined} />
      <Seg to="/issues" value={summary.tasks.inProgress} label="in progress" color="#38bdf8" />
      {errors ? <Seg to="/agents" value={errors} label="agents in error" color="#ef4444" /> : null}
      {summary.pendingApprovals + summary.budgets.pendingApprovals ? <Seg to="/approvals" value={summary.pendingApprovals + summary.budgets.pendingApprovals} label="approvals" color="#f59e0b" /> : null}
    </span>
    <span className="ax-metrics-k">today</span>
    <span className="ax-metrics-v">
      <Seg to="/activity" value={total.at(-1) ?? 0} label="runs" />
      <Seg to="/activity/costs" value={formatCost(cents) || "$0"} label="spent" color="#2dd4bf" />
      <Seg to="/activity/costs" value={formatTokens(tokens) || "0"} label="tok" color="#2dd4bf" />
      <Seg to="/activity" value={failed.at(-1) ?? 0} label="failed" color={red(failed.at(-1) ?? 0)} />
    </span>
    <span className="ax-metrics-k">14d</span>
    <span className="ax-metrics-v">
      <Seg to="/activity" value={sum(total)} label="runs" series={total} color="#38bdf8" />
      <Seg to="/activity" value={sum(failed)} label={topCause ? `failed (${topCause[1]} ${topCause[0]})` : "failed"} series={failed} color={red(sum(failed))} />
      <Seg to="/activity" value={sum(recovered)} label="recovered" color={sum(recovered) ? "#f59e0b" : undefined} />
    </span>
    <span className="ax-metrics-k">7d·mo</span>
    <span className="ax-metrics-v">
      <Seg to="/activity" value={rate === null ? "–" : `${rate}%`} label="success" series={rateSeries.slice(-7)} color={rate !== null && rate < 80 ? "#f97316" : "#22c55e"} />
      <Seg to="/activity/costs" value={formatCost(summary.costs.monthSpendCents) || "$0"} label={summary.costs.monthBudgetCents ? `of ${formatCost(summary.costs.monthBudgetCents)} month` : "month"} color="#eab308" />
      <Seg to="/issues" value={summary.tasks.done} label="done" />
      <Seg to="/agents" value={agentsOn} label={`agents (${summary.agents.paused} paused)`} />
    </span>
  </div>;
}
