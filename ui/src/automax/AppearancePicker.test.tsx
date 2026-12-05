// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AGENT_PALETTE_IDS, appearanceForPalette } from "@paperclipai/shared";
import { AppearancePicker, withLook } from "./AppearancePicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps an uploaded photo when changing the look", () => {
  const photo = { ...appearanceForPalette("ruby"), customAvatarAssetId: "00000000-0000-4000-8000-000000000001" };
  expect(withLook(photo, { shape: "sphere" })).toEqual({ ...photo, shape: "sphere" });
  expect(withLook({ ...photo, shape: "sphere" }, { shape: "cap" })).toEqual(photo);
});

it("offers three shapes and every palette, and reports picks", () => {
  const onChange = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<AppearancePicker value={appearanceForPalette("bubblegum-sky")} onChange={onChange} name="Atlas" />));
  const shapes = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Shape"] [role="radio"]')];
  expect(shapes.map(b => b.textContent)).toEqual(["Cap", "Capsule", "Sphere"]);
  expect(shapes[0].getAttribute("aria-checked")).toBe("true");
  act(() => shapes[2].click());
  expect(onChange).toHaveBeenLastCalledWith(appearanceForPalette("bubblegum-sky", "sphere"));
  const colors = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Colors"] [role="radio"]')];
  expect(colors).toHaveLength(AGENT_PALETTE_IDS.length);
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Midnight Ink"]')!.click());
  expect(onChange).toHaveBeenLastCalledWith(appearanceForPalette("midnight-ink"));
  act(() => root.unmount());
  host.remove();
});
