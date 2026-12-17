import type { ReactNode } from "react";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { AgentNameChip } from "./agentIdentity";
import { exactTime } from "./age";

/**
 * One-line audit row: actor chip · verb · entity · ↪on-behalf · ▶run · age.
 * A quoted excerpt, case transition or document key gets one muted clamped line under it.
 * The raw action key moves into the row's title tooltip.
 */
export function AxAuditLine({ actor, verb, entity, onBehalf, runHref, detail, action, age, dateTime }: {
  actor: { kind: "agent" | "user" | "other"; name: string; adapterType?: string | null };
  verb: string;
  entity: ReactNode;
  onBehalf?: string | null;
  runHref?: string | null;
  detail?: ReactNode;
  action: string;
  age: string;
  dateTime: string;
}) {
  const who = actor.kind === "agent"
    ? <AgentNameChip name={actor.name} adapterType={actor.adapterType} className="ax-act-chip shrink-0" />
    : <span className={cn("ax-act-who shrink-0", actor.kind === "other" && "ax-act-sys")}>{actor.kind === "user" ? "👤 " : "⚙ "}{actor.kind === "user" ? actor.name.split(" ")[0] : actor.name}</span>;
  return (
    <li className="ax-audit" title={action} data-automax="audit-line">
      <div className="ax-act">
        {who}
        <span className="ax-act-verb">{verb}</span>
        <span className="ax-act-target">{entity}</span>
        {onBehalf ? <span className="ax-act-id shrink-0" title={`on behalf of ${onBehalf}`}>↪{onBehalf.split(" ")[0]}</span> : null}
        {runHref ? <Link to={runHref} className="ax-audit-run shrink-0" aria-label="View run">▶run</Link> : null}
        <time className="ax-act-age shrink-0" dateTime={dateTime} title={exactTime(dateTime)}>{age}</time>
      </div>
      {detail ? <div className="ax-audit-detail">{detail}</div> : null}
    </li>
  );
}
