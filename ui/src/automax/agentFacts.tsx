// automax patch: facts on each Agents-page row: live task + what the run is doing, month spend
// against budget, last heartbeat age. Reads the company live-runs list every page shares.
import { useQuery } from "@tanstack/react-query";
import type { Agent } from "@paperclipai/shared";
import { Zap } from "lucide-react";
import { heartbeatsApi } from "@/api/heartbeats";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { shortAge } from "./meta";
import { automaxPatch } from "./runner";
import { formatCost } from "./summaries";

export function AxAgentFacts({ agent }: { agent: Agent }) {
  return automaxPatch() ? <Facts agent={agent} /> : null;
}

function Facts({ agent }: { agent: Agent }) {
  const { data: live } = useQuery({
    queryKey: queryKeys.liveRuns(agent.companyId), queryFn: () => heartbeatsApi.liveRunsForCompany(agent.companyId),
    staleTime: 15_000, refetchInterval: 30_000,
  });
  const run = live?.find(item => item.agentId === agent.id);
  const { data: issue } = useQuery({
    queryKey: ["automax", "issue-core", run?.issueId ?? ""], queryFn: () => issuesApi.getCore(run!.issueId!),
    enabled: !!run?.issueId, staleTime: 60_000,
  });
  const spent = agent.spentMonthlyCents ?? 0;
  const budget = agent.budgetMonthlyCents ?? 0;
  const pct = budget ? Math.round((spent / budget) * 100) : null;
  const spendColor = pct !== null && pct >= 80 ? "#ef4444" : spent >= 100 ? "#f59e0b" : "#22c55e";
  return <span className="ax-agent-facts" data-automax="agent-facts">
    {run ? <span className="ax-chip" style={{ color: "#22c55e", borderColor: "#22c55e88", background: "#22c55e22" }} title={run.currentStatusMessage ?? "running"}>
      <Zap className="size-[1em]" />{issue?.identifier ?? "live"}{run.currentToolName ? ` · ${run.currentToolName}` : ""}
    </span> : null}
    {spent || budget ? <span className="ax-chip" style={{ color: spendColor, borderColor: `${spendColor}88`, background: `${spendColor}22` }}
      title={`Spent ${formatCost(spent) || "$0"} this month${budget ? ` of ${formatCost(budget)}` : ""}`}>
      {formatCost(spent) || "$0"}{budget ? <span className="opacity-70">/{formatCost(budget)}</span> : null}
    </span> : null}
    {agent.lastHeartbeatAt ? <span className="ax-chip ax-chip-plain font-mono text-muted-foreground" title="Last heartbeat">♥{shortAge(agent.lastHeartbeatAt)}</span> : null}
  </span>;
}
