// automax patch: pack the facts a row already carries (agent, project, priority, live run,
// blockers, unread replies, live sub-tasks, age) into one line of small coloured chips, so a
// phone shows them without a tap. Data comes from what the page already loaded plus the
// agent and project lists every board page caches; no per-row requests.
import type { CSSProperties, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Agent, AttentionItem, Issue } from "@paperclipai/shared";
import { AlertOctagon, Ban, Check, CircleHelp, Cpu, Eye, GitFork, Hand, ImageIcon, Lock, MessageSquare, Network, OctagonX, RotateCcw, Wallet, Zap } from "lucide-react";
import { agentsApi } from "@/api/agents";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { queryKeys } from "@/lib/queryKeys";
import { AgentNameChip } from "./agentIdentity";
import { automaxPatch } from "./runner";
import { formatCost, formatTokens, useAxSummary } from "./summaries";

export function useAxAgents(companyId: string | null | undefined) {
  const { data } = useQuery({
    queryKey: queryKeys.agents.list(companyId ?? ""),
    queryFn: () => agentsApi.list(companyId!),
    enabled: !!companyId && automaxPatch(),
    staleTime: 60_000,
  });
  return data;
}

export function useAxProjects(companyId: string | null | undefined) {
  const { data } = useQuery({ ...companyProjectsQuery(companyId ?? ""), enabled: !!companyId && automaxPatch(), staleTime: 60_000 });
  return data;
}

const PRIORITY: Record<string, { glyph: string; color: string; label: string }> = {
  critical: { glyph: "‼", color: "#ef4444", label: "Critical" },
  high: { glyph: "▲", color: "#f97316", label: "High" },
  medium: { glyph: "◆", color: "#eab308", label: "Medium" },
  low: { glyph: "▼", color: "#64748b", label: "Low" },
};

export function PriorityGlyph({ priority }: { priority: string | null | undefined }) {
  const p = priority ? PRIORITY[priority] : undefined;
  if (!p) return null;
  return <span className="ax-chip ax-chip-plain font-black" style={{ color: p.color }} title={`${p.label} priority`} aria-label={`${p.label} priority`}>{p.glyph}</span>;
}

export function ProjectChip({ name, color }: { name: string; color?: string | null }) {
  const bg = color ?? "#64748b";
  return <span className="ax-chip" style={{ background: `${bg}33`, color: bg, borderColor: `${bg}88` } as CSSProperties} title={`Project ${name}`}>
    <span className="ax-dot" style={{ background: bg }} />{name}
  </span>;
}

function Chip({ children, color, title }: { children: ReactNode; color: string; title: string }) {
  return <span className="ax-chip" style={{ color, borderColor: `${color}88`, background: `${color}22` }} title={title}>{children}</span>;
}

export function shortAge(date: Date | string | null | undefined): string {
  if (!date) return "";
  const s = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 7))}w`;
}

function agentChip(agents: Agent[] | undefined, id: string | null | undefined) {
  const agent = id ? agents?.find(item => item.id === id) : undefined;
  return agent ? <AgentNameChip name={agent.name} adapterType={agent.adapterType} className="ax-chip" /> : null;
}

/** Inline chips after a task title (task lists). Hidden on wide screens by dense.css. */
export function AxIssueMeta({ issue }: { issue: Issue }) {
  return automaxPatch() ? <IssueMeta issue={issue} /> : null;
}

function IssueMeta({ issue }: { issue: Issue }) {
  const agents = useAxAgents(issue.companyId);
  const projects = useAxProjects(issue.companyId);
  const project = issue.project ?? (issue.projectId ? projects?.find(item => item.id === issue.projectId) : undefined);
  const run = issue.activeRun;
  const blockers = issue.blockedBy?.filter(item => item.status !== "done" && item.status !== "cancelled").length ?? 0;
  return <span className="ax-meta" data-automax="issue-meta">
    {issue.identifier ? <span className="ax-chip ax-chip-plain font-mono text-muted-foreground">{issue.identifier}</span> : null}
    <span className="ax-chip ax-chip-plain font-mono text-muted-foreground">{shortAge(issue.lastActivityAt ?? issue.updatedAt)}</span>
    <PriorityGlyph priority={issue.priority} />
    {run ? <Chip color={run.status === "failed" ? "#ef4444" : "#22c55e"} title={`Run ${run.status}`}><Zap className="size-[1em]" />{run.status === "running" ? "live" : run.status}</Chip> : null}
    {agentChip(agents, issue.assigneeAgentId)}
    {project ? <ProjectChip name={project.name} color={project.color} /> : null}
    {blockers ? <Chip color="#ef4444" title={`Blocked by ${blockers}`}><Lock className="size-[1em]" />{blockers}</Chip> : null}
    {issue.unreadMessageCount ? <Chip color="#38bdf8" title={`${issue.unreadMessageCount} unread`}><MessageSquare className="size-[1em]" />{issue.unreadMessageCount}</Chip> : null}
    {issue.runningDescendantCount ? <Chip color="#a78bfa" title={`${issue.runningDescendantCount} sub-tasks running`}><Network className="size-[1em]" />{issue.runningDescendantCount}</Chip> : null}
    <SummaryChips companyId={issue.companyId} issueId={issue.id} agents={agents} shownAgentId={issue.assigneeAgentId} />
    {(issue.labels ?? []).slice(0, 3).map(label => <Chip key={label.id} color={label.color ?? "#94a3b8"} title={`Label ${label.name}`}>{label.name}</Chip>)}
  </span>;
}

/** Cost so far, comment count and who spoke last, from the batched summary read. */
export function SummaryChips({ companyId, issueId, agents, shownAgentId }: { companyId: string; issueId: string | null | undefined; agents: Agent[] | undefined; shownAgentId?: string | null }) {
  const summary = useAxSummary(companyId, issueId);
  if (!summary) return null;
  const cost = formatCost(summary.costCents);
  const dollars = summary.costCents / 100;
  const costColor = dollars >= 5 ? "#ef4444" : dollars >= 1 ? "#f59e0b" : "#22c55e";
  const last = summary.lastComment;
  const sameAsShown = !!last?.agentId && last.agentId === shownAgentId;
  const lastAgent = last?.agentId && !sameAsShown ? agents?.find(item => item.id === last.agentId) : undefined;
  return <>
    {cost ? <Chip color={costColor} title={`Spent ${cost} so far`}>{cost}</Chip> : null}
    {summary.tokens ? <Chip color="#2dd4bf" title={`${summary.tokens.toLocaleString()} tokens in + out`}><Cpu className="size-[1em]" />{formatTokens(summary.tokens)}</Chip> : null}
    {summary.commentCount ? <Chip color="#94a3b8" title={`${summary.commentCount} comments`}><MessageSquare className="size-[1em]" />{summary.commentCount}</Chip> : null}
    {last ? <span className="ax-chip ax-chip-plain" title={`Last comment ${shortAge(last.at)} ago`}>
      <span className="text-muted-foreground">↩</span>
      {sameAsShown ? null : lastAgent ? <AgentNameChip name={lastAgent.name} adapterType={lastAgent.adapterType} className="ax-chip" />
        : <span className="ax-chip" style={{ color: "#f59e0b", borderColor: "#f59e0b88", background: "#f59e0b22" }}>{last.userId ? "you" : "system"}</span>}
      <span className="font-mono text-muted-foreground">{shortAge(last.at)}</span>
    </span> : null}
  </>;
}

/** What kind of ask a Needs You card is, as one coloured icon. */
export function AttentionKindIcon({ type }: { type: string }) {
  const map: Record<string, [typeof Eye, string]> = {
    review_task: [Eye, "#a78bfa"], review_deliverable: [Eye, "#a78bfa"], review_plan: [Eye, "#a78bfa"], review_items: [Eye, "#a78bfa"],
    answer_questions: [CircleHelp, "#38bdf8"], make_choice: [GitFork, "#38bdf8"], confirm: [Check, "#38bdf8"],
    suggested_tasks: [Check, "#22c55e"], board_approval: [Hand, "#f59e0b"], join_request: [Hand, "#f59e0b"],
    tool_access: [Lock, "#f59e0b"], connect_service: [Lock, "#f59e0b"], failed_run: [OctagonX, "#ef4444"],
    budget_stop: [Wallet, "#ef4444"], blocked_task: [Ban, "#ef4444"], recovery: [RotateCcw, "#ef4444"],
  };
  const [Icon, color] = map[type] ?? [AlertOctagon, "#94a3b8"];
  return <Icon className="ax-kind-icon" style={{ color }} aria-hidden />;
}

/** Chips for a Needs You card: id, age, priority, assignee agent, project, pictures. */
export function AxAttentionMeta({ item }: { item: AttentionItem }) {
  return automaxPatch() ? <AttentionMeta item={item} /> : null;
}

function AttentionMeta({ item }: { item: AttentionItem }) {
  const agents = useAxAgents(item.companyId);
  const task = item.relatedIssue ?? (item.subject.kind === "issue" ? item.subject : null);
  const meta = (task?.metadata ?? item.subject.metadata ?? {}) as Record<string, unknown>;
  const images = (item as { detail?: { images?: unknown[] } }).detail?.images?.length ?? 0;
  const requester = item.requester?.kind === "agent" ? item.requester.id : null;
  const agentId = (typeof meta.assigneeAgentId === "string" ? meta.assigneeAgentId : null) ?? requester;
  return <span className="ax-meta ax-meta-always" data-automax="attention-meta">
    <span className="ax-chip ax-chip-plain font-mono text-muted-foreground">{shortAge(item.activityAt)}</span>
    <PriorityGlyph priority={typeof meta.priority === "string" ? meta.priority : null} />
    {agentChip(agents, agentId)}
    {item.project ? <ProjectChip name={item.project.name} color={item.project.color} /> : null}
    {task ? <SummaryChips companyId={item.companyId} issueId={task.id} agents={agents} shownAgentId={agentId} /> : null}
    {images ? <Chip color="#f472b6" title={`${images} pictures`}><ImageIcon className="size-[1em]" />{images}</Chip> : null}
    {item.decideBy ? <Chip color={new Date(item.decideBy) < new Date() ? "#ef4444" : "#f59e0b"} title="Decide by">due {new Date(item.decideBy).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</Chip> : null}
  </span>;
}


/** Second line under a sidebar recent task: agent, project, cost, comments. */
export function AxRecentMeta({ companyId, issueId }: { companyId: string; issueId: string }) {
  return automaxPatch() ? <RecentMeta companyId={companyId} issueId={issueId} /> : null;
}

function RecentMeta({ companyId, issueId }: { companyId: string; issueId: string }) {
  const agents = useAxAgents(companyId);
  const projects = useAxProjects(companyId);
  const summary = useAxSummary(companyId, issueId);
  if (!summary) return null;
  const project = summary.projectId ? projects?.find(item => item.id === summary.projectId) : undefined;
  const cost = formatCost(summary.costCents);
  return <span className="ax-meta ax-recent-meta" data-automax="recent-meta">
    {agentChip(agents, summary.assigneeAgentId)}
    {project ? <ProjectChip name={project.name} color={project.color} /> : null}
    {cost ? <Chip color={summary.costCents >= 500 ? "#ef4444" : summary.costCents >= 100 ? "#f59e0b" : "#22c55e"} title={`Spent ${cost} so far`}>{cost}</Chip> : null}
    {summary.tokens ? <Chip color="#2dd4bf" title={`${summary.tokens.toLocaleString()} tokens in + out`}><Cpu className="size-[1em]" />{formatTokens(summary.tokens)}</Chip> : null}
    {summary.commentCount ? <Chip color="#94a3b8" title={`${summary.commentCount} comments`}><MessageSquare className="size-[1em]" />{summary.commentCount}</Chip> : null}
  </span>;
}
