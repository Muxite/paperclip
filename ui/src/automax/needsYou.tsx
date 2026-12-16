// automax patch: a Needs You card heading as one dense line: kind icon, task id, the title
// (point first, no 'Review “…”' wrapper), then age, priority, agent, project and pictures.
import { attentionCardType, type AttentionItem } from "@paperclipai/shared";
import { AttentionKindIcon, AxAttentionMeta } from "./meta";
import { AxTitle } from "./title";

export function AxCardHeading({ item, title }: { item: AttentionItem; title: string }) {
  const type = attentionCardType(item);
  const task = item.relatedIssue ?? (item.subject.kind === "issue" ? item.subject : null);
  // A review card's ask is always "Review “<task title>”": the icon says review, show the title.
  const text = type === "review_task" && task?.title ? task.title : title;
  return <span data-automax="card-heading">
    <AttentionKindIcon type={type} />
    {task?.identifier ? <span className="ax-id">{task.identifier}</span> : null}
    <AxTitle title={text} />
    <AxAttentionMeta item={item} />
  </span>;
}
