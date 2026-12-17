// automax patch: two dense sidebar sections under Recents.
// Agents: status dot, driver logo + name, what the live run is doing (task id + tool / status
// line), month spend. Projects: colour dot, name, task count. One row each, no taps needed.
import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@paperclipai/shared";
import { heartbeatsApi, type LiveRunForIssue } from "@/api/heartbeats";
import { issuesApi } from "@/api/issues";
import { useCompany } from "@/context/CompanyContext";
import { Link } from "@/lib/router";
import { queryKeys } from "@/lib/queryKeys";
import { agentRouteRef, projectRouteRef } from "@/lib/utils";
import { AgentNameChip } from "./agentIdentity";
import { useAxAgents, useAxProjects } from "./meta";
import { automaxPatch } from "./runner";
import { formatCost } from "./summaries";

const STATUS_COLOR: Record<string, string> = {
  running: "#22c55e", active: "#38bdf8", idle: "#64748b", paused: "#eab308",
  error: "#ef4444", pending_approval: "#a78bfa", terminated: "#334155",
};

export function AxSidebarRoster() {
  return automaxPatch() ? <Roster /> : null;
}

function Roster() {
  const { selectedCompanyId: companyId } = useCompany();
  const agents = useAxAgents(companyId);
  const projects = useAxProjects(companyId);
  const { data: live } = useQuery({
    queryKey: queryKeys.liveRuns(companyId ?? ""), queryFn: () => heartbeatsApi.liveRunsForCompany(companyId!),
    enabled: !!companyId, staleTime: 15_000, refetchInterval: 30_000,
  });
  if (!companyId) return null;
  const runByAgent = new Map<string, LiveRunForIssue>();
  for (const run of live ?? []) if (!runByAgent.has(run.agentId)) runByAgent.set(run.agentId, run);
  const roster = (agents ?? []).filter(agent => agent.status !== "terminated")
    .sort((a, b) => Number(runByAgent.has(b.id)) - Number(runByAgent.has(a.id)) || a.name.localeCompare(b.name));
  const openProjects = (projects ?? []).filter(project => !project.archivedAt);
  return <div className="ax-roster" data-automax="sidebar-roster">
    {roster.length ? <div className="ax-roster-head">Agents <span>{runByAgent.size} live · {roster.length}</span></div> : null}
    {roster.map(agent => <AgentRow key={agent.id} agent={agent} run={runByAgent.get(agent.id)} />)}
    {openProjects.length ? <div className="ax-roster-head">Projects <span>{openProjects.length}</span></div> : null}
    {openProjects.map(project => {
      const color = project.color ?? "#64748b";
      return <Link key={project.id} to={`/projects/${projectRouteRef(project)}/issues`} className="ax-roster-row" title={project.name}>
        <span className="ax-dot" style={{ background: color }} />
        <span className="ax-roster-name" style={{ color }}>{project.name}</span>
        {project.taskCount ? <span className="ax-roster-num">{project.taskCount}</span> : null}
      </Link>;
    })}
  </div>;
}

function AgentRow({ agent, run }: { agent: Agent; run: LiveRunForIssue | undefined }) {
  const { data: issue } = useQuery({
    queryKey: ["automax", "issue-core", run?.issueId ?? ""],
    queryFn: () => issuesApi.getCore(run!.issueId!),
    enabled: !!run?.issueId, staleTime: 60_000,
  });
  const status = run ? "running" : agent.status;
  const doing = run?.currentToolName ?? run?.currentStatusMessage ?? null;
  const spent = formatCost(agent.spentMonthlyCents ?? 0);
  return <Link to={`/agents/${encodeURIComponent(agentRouteRef(agent))}`} className="ax-roster-row" title={`${agent.name}: ${status}${doing ? `, ${doing}` : ""}`}>
    <span className={`ax-dot${run ? " ax-pulse-dot" : ""}`} style={{ background: STATUS_COLOR[status] ?? "#64748b" }} />
    <AgentNameChip name={agent.name} adapterType={agent.adapterType} className="ax-chip ax-roster-agent" />
    {run ? <span className="ax-roster-doing">{issue?.identifier ? <b>{issue.identifier}</b> : null} {doing ?? "running"}</span>
      : <span className="ax-roster-doing opacity-60">{agent.status}</span>}
    {spent ? <span className="ax-roster-num">{spent}</span> : null}
  </Link>;
}
