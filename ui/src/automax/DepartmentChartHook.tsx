// automax patch: the one-line hook pages/OrgChart.tsx calls before drawing upstream's chart. Not a React hook
// (no state): once the company sync has written departments it returns the department chart, else null.
import type { Agent } from "@paperclipai/shared";
import type { OrgNode } from "@/api/agents";
import { automaxPatch } from "./patch";
import { hasDepartments } from "./departments";
import { DepartmentChart } from "./DepartmentChart";

export function AxDepartmentChartHook({ orgTree, agents, matchingAgentIds }: {
  orgTree: OrgNode[] | undefined; agents: Agent[] | undefined; matchingAgentIds?: ReadonlySet<string>;
}) {
  if (!automaxPatch() || !orgTree || !agents || !hasDepartments(agents)) return null;
  return <DepartmentChart orgTree={orgTree} agents={agents} matchingAgentIds={matchingAgentIds} />;
}
