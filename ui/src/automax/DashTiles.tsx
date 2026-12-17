// automax patch: a dense row of small number tiles under the dashboard's four big cards, each
// with a 14-day sparkline where there is a series: live runs, Needs You, runs today, failures,
// recoveries, success rate, blocked/open tasks, today's spend and tokens, the top failure cause.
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
  const points = values.map((v, i) => `${(i * step).toFixed(1)},${(22 - (v / max) * 20).toFixed(1)}`).join(" ");
  return <svg className="ax-spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden>
    <polyline points={`0,24 ${points} 100,24`} fill={`${color}33`} stroke="none" />
    <polyline points={points} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
  </svg>;
}

function Tile({ to, label, value, color, series, sub }: { to: string; label: string; value: string | number; color: string; series?: number[]; sub?: string }) {
  return <Link to={to} className="ax-tile" style={{ borderTopColor: color }}>
    <span className="ax-tile-value" style={{ color }}>{value}</span>
    <span className="ax-tile-label">{label}{sub ? <em>{sub}</em> : null}</span>
    {series ? <Spark values={series} color={color} /> : null}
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
  return <div className="ax-tiles" data-automax="dash-tiles">
    <Tile to="/agents" label="live now" value={liveCount} color={liveCount ? "#22c55e" : "#64748b"} />
    <Tile to="/decisions" label="needs you" value={attention?.deskBadgeCount ?? "–"} color="#a78bfa" />
    <Tile to="/activity" label="runs today" sub={`${sum(total)} /14d`} value={total.at(-1) ?? 0} color="#38bdf8" series={total} />
    <Tile to="/activity" label="failed 14d" sub={`today ${failed.at(-1) ?? 0}`} value={sum(failed)} color="#ef4444" series={failed} />
    <Tile to="/activity" label="recovered 14d" value={sum(recovered)} color="#f59e0b" series={recovered} />
    <Tile to="/activity" label="success 7d" value={rate === null ? "–" : `${rate}%`} color={rate !== null && rate < 80 ? "#f97316" : "#22c55e"} series={rateSeries} />
    <Tile to="/issues" label="blocked" sub={`${summary.tasks.open} open`} value={summary.tasks.blocked} color="#f97316" />
    <Tile to="/issues" label="done" value={summary.tasks.done} color="#64748b" />
    <Tile to="/activity/costs" label="spend today" value={formatCost(cents) || "$0"} color="#2dd4bf" sub={tokens ? `${formatTokens(tokens)} tok` : undefined} />
    {topCause ? <Tile to="/activity" label="top failure" value={`×${topCause[1]}`} sub={topCause[0]} color="#ef4444" /> : null}
  </div>;
}
