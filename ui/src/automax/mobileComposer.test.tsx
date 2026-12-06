// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ComposerImageAttachments } from "@/components/task-chat/ComposerImageAttachments";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const images = Array.from({ length: 12 }, (_, i) => ({ id: `i${i}`, name: `img${i}.png`, status: "attached" as const }));

function rowClass(mobile: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<ComposerImageAttachments mobile={mobile} images={images} onRemove={() => {}} />));
  const cls = host.querySelector('[data-testid="task-chat-composer-images"]')!.className;
  act(() => root.unmount());
  return cls;
}

it("keeps phone image previews on one sideways-scrolling row", () => {
  expect(rowClass(true)).toContain("overflow-x-auto");
  expect(rowClass(true)).not.toContain("flex-wrap");
  expect(rowClass(false)).toContain("flex-wrap");
});
