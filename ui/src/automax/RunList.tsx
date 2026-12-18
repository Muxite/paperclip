// automax patch: the dashboard's recent runs as a flat list instead of boxed cards.
// One header line ("Recent runs 50 · see all"), then one flowing block per run:
//   status glyph · task title agent · tag · AUT-id · run state ...... age
// The meta follows the title on the same line and wraps with it: no ellipsis.
// A coloured rail marks only running / failed runs. The whole row opens the task.
import { useQueries } from "@tanstack/react-query";
import type { Issue } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import type { LiveRunForIssue } from "@/api/heartbeats";
import { StatusGlyph } from "@/components/StatusGlyph";
import { Link } from "@/lib/router";
import { queryKeys } from "@/lib/queryKeys";
import { AgeOrStale } from "./age";
import { nameHue, splitTitle } from "./title";

const ROWS = 10;
const NOTABLE: Record<string, string> = { running: "#22c55e", queued: "#38bdf8", failed: "#ef4444", timed_out: "#ef4444", cancelled: "#94a3b8" };

function latest(a: Date | string | null | undefined, b: Date | string | null | undefined) {
  const ta = a ? new Date(a).getTime() : 0, tb = b ? new Date(b).getTime() : 0;
  return Math.max(ta, tb) || null;
}

export function AxRunList({ runs, title }: { runs: LiveRunForIssue[]; title: string }) {
  const shown = runs.slice(0, ROWS);
  const ids = [...new Set(shown.map(run => run.issueId).filter((id): id is string => !!id))];
  const queries = useQueries({ queries: ids.map(id => ({ queryKey: queryKeys.issues.detail(id), queryFn: () => issuesApi.get(id), staleTime: 30_000 })) });
  const byId = new Map<string, Issue>();
  queries.forEach(query => { if (query.data) byId.set(query.data.id, query.data); });
  return <section className="ax-runs" data-automax="run-list">
    <div className="ax-section-line">
      <span>{title === "Agents" ? "Recent runs" : title}</span><b className="ax-num">{runs.length}</b>
      <Link to="/dashboard/live" className="ax-section-link">see all ›</Link>
    </div>
    {runs.length === 0 ? <div className="ax-empty">No recent runs.</div> : null}
    {shown.map(run => {
      const issue = run.issueId ? byId.get(run.issueId) : undefined;
      const rail = NOTABLE[run.status];
      const when = run.finishedAt ?? run.startedAt ?? run.createdAt;
      const parts = issue ? splitTitle(issue.title) : null;
      const to = run.issueId ? `/issues/${issue?.identifier ?? run.issueId}` : `/agents/${run.agentId}/runs/${run.id}`;
      return <Link key={run.id} to={to} className="ax-row" style={rail ? { boxShadow: `inset 3px 0 0 ${rail}` } : undefined}
        title={`${run.agentName} · ${run.status}${issue ? ` · ${issue.title}` : ""}`}>
        {issue ? <StatusGlyph status={issue.status} size="sm" /> : <span className="ax-dot" style={{ background: rail ?? "#64748b" }} />}
        <span className="ax-row-body">
          <span className="ax-row-title">{parts ? `${parts.lead}${parts.text}` : run.invocationSource === "timer" ? "Scheduled heartbeat" : run.issueId ? "Loading…" : "No linked task"}</span>
          {" "}
          <span className="ax-row-meta">
            <span style={{ color: `hsl(${nameHue(run.agentName)} 70% var(--ax-name-l, 40%))`, fontWeight: 700 }}>{run.agentName}</span>
            {parts?.slug ? <><i>·</i><span>{parts.slug}</span></> : null}
            {issue?.identifier ? <><i>·</i><span className="ax-num">{issue.identifier}</span></> : null}
            {rail ? <><i>·</i><span style={{ color: rail, fontWeight: 700 }}>{run.status.replace(/_/g, " ")}</span></> : null}
            {run.status === "running" && run.currentToolName ? <><i>·</i><span>{run.currentToolName}</span></> : null}
          </span>
        </span>
        {issue
          ? <AgeOrStale when={latest(issue.lastActivityAt ?? issue.updatedAt, when)} status={issue.status} className="ax-row-age ax-num" />
          : <AgeOrStale when={when} status={run.status} lastActivity={run.lastUsefulActionAt ?? when} className="ax-row-age ax-num" />}
      </Link>;
    })}
  </section>;
}
