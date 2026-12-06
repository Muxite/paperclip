// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ComposerAddMenu } from "@/components/task-chat/ComposerAddMenu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("offers Sketch in the composer's add menu and opens it", () => {
  const onSketch = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<ComposerAddMenu mode="standard" mobile onAttachFile={() => {}} onSketch={onSketch} triggerTestId="add" />));
  act(() => host.querySelector<HTMLButtonElement>('[data-testid="add"]')!.click());
  const item = document.querySelector<HTMLButtonElement>('[data-testid="composer-add-sketch"]');
  expect(item?.textContent).toContain("Sketch");
  act(() => item!.click());
  expect(onSketch).toHaveBeenCalledOnce();
  act(() => root.unmount());
});
