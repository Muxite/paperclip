// automax patch: cost so far, comment count, last commenter, assignee and project for any task
// a list shows. Every row asks for its own id; ids asked for in the same moment go to the
// server as ONE request (GET .../automax/issue-summaries?ids=a,b,c), so a list of 40 rows
// costs one round trip, and react-query keeps each answer per id.
import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import { automaxPatch } from "./runner";

export interface AxIssueSummary {
  issueId: string;
  assigneeAgentId: string | null;
  projectId: string | null;
  costCents: number;
  /** Input + output tokens, the work done even when a subscription run costs $0. */
  tokens: number;
  commentCount: number;
  lastComment: { agentId: string | null; userId: string | null; authorType: string | null; at: string } | null;
}

const MAX_IDS = 200;
const WINDOW_MS = 25;

type Waiter = { resolve: (value: AxIssueSummary | null) => void; reject: (error: unknown) => void };
const pending = new Map<string, Map<string, Waiter[]>>();
let timer: ReturnType<typeof setTimeout> | null = null;

export type SummaryFetch = (companyId: string, ids: string[]) => Promise<AxIssueSummary[]>;
let fetchSummaries: SummaryFetch = (companyId, ids) =>
  api.get<{ items: AxIssueSummary[] }>(`/companies/${companyId}/automax/issue-summaries?ids=${ids.join(",")}`).then(body => body.items);

/** Tests swap the network call. */
export function setSummaryFetch(fn: SummaryFetch) { fetchSummaries = fn; }

function flush() {
  timer = null;
  const batches = [...pending.entries()];
  pending.clear();
  for (const [companyId, waiting] of batches) {
    const ids = [...waiting.keys()];
    for (let i = 0; i < ids.length; i += MAX_IDS) {
      const chunk = ids.slice(i, i + MAX_IDS);
      fetchSummaries(companyId, chunk).then(items => {
        const byId = new Map(items.map(item => [item.issueId, item]));
        for (const id of chunk) for (const w of waiting.get(id) ?? []) w.resolve(byId.get(id) ?? null);
      }, error => {
        for (const id of chunk) for (const w of waiting.get(id) ?? []) w.reject(error);
      });
    }
  }
}

export function loadSummary(companyId: string, issueId: string): Promise<AxIssueSummary | null> {
  return new Promise((resolve, reject) => {
    let company = pending.get(companyId);
    if (!company) pending.set(companyId, company = new Map());
    const list = company.get(issueId) ?? [];
    list.push({ resolve, reject });
    company.set(issueId, list);
    timer ??= setTimeout(flush, WINDOW_MS);
  });
}

export function useAxSummary(companyId: string | null | undefined, issueId: string | null | undefined) {
  const { data } = useQuery({
    queryKey: ["automax", "issue-summary", companyId ?? "", issueId ?? ""],
    queryFn: () => loadSummary(companyId!, issueId!),
    enabled: !!companyId && !!issueId && automaxPatch(),
    staleTime: 60_000,
    retry: false,
  });
  return data ?? null;
}

export function formatCost(cents: number): string {
  if (cents <= 0) return "";
  const dollars = cents / 100;
  if (dollars < 0.01) return "<$.01";
  if (dollars < 10) return `$${dollars.toFixed(2).replace(/^0/, "")}`;
  if (dollars < 1000) return `$${Math.round(dollars)}`;
  return `$${(dollars / 1000).toFixed(1)}k`;
}

export function formatTokens(n: number): string {
  if (n <= 0) return "";
  if (n < 1000) return `${n}`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
