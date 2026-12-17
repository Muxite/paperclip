import type { ReactNode } from "react";
import { Link } from "@/lib/router";
import { cn } from "@/lib/utils";
import { AgentNameChip } from "./agentIdentity";
import { exactTime } from "./age";

/**
 * One-line activity row: actor chip · verb · target · id · age.
 * Wraps only when the target does not fit; the whole row is one tap target.
 */
export function AxActivityLine({ actorName, actorKind, adapterType, verb, target, targetNote, identifier, age, at, link, className }: {
  actorName: string;
  actorKind: "agent" | "user" | "system";
  adapterType?: string | null;
  verb: string;
  target?: string | null;
  targetNote?: string | null;
  identifier?: string | null;
  age: string;
  at?: Date | string;
  link: string | null;
  className?: string;
}) {
  const actor: ReactNode = actorKind === "agent"
    ? <AgentNameChip name={actorName} adapterType={adapterType} className="ax-act-chip shrink-0" />
    : <span className={cn("ax-act-who shrink-0", actorKind === "system" && "ax-act-sys")}>{actorKind === "system" ? "⚙ " : "👤 "}{actorKind === "user" ? actorName.split(" ")[0] : actorName}</span>;
  const body = (
    <>
      {actor}
      <span className="ax-act-verb">{verb}</span>
      {target ? <span className="ax-act-target" title={[target, targetNote].filter(Boolean).join(" — ")}>{target}{targetNote ? <span className="ax-act-note"> — {targetNote}</span> : null}</span> : <span className="ax-act-target" />}
      {identifier ? <span className="ax-act-id shrink-0">{identifier}</span> : null}
      <span className="ax-act-age shrink-0" title={at ? exactTime(at) : undefined}>{age}</span>
    </>
  );
  const cls = cn("ax-act dashboard-list-row", className);
  return link
    ? <Link to={link} className={cn(cls, "no-underline text-inherit")} data-automax="activity-line">{body}</Link>
    : <div className={cls} data-automax="activity-line">{body}</div>;
}
