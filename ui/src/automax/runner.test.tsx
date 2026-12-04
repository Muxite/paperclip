// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { automaxDefaultRunner, RunnerPicker, runnerSwitchable, splitAutomaxAdapters } from "./runner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { __AUTOMAX_PATCH__?: boolean }).__AUTOMAX_PATCH__ = true;

describe("automax runner patch", () => {
  it("defaults to Legacy", () => {
    expect(automaxDefaultRunner()).toBe("legacy");
  });

  it("only offers a runner choice for harnesses that have both runners", () => {
    expect(runnerSwitchable("claude_local")).toBe(true);
    expect(runnerSwitchable("codex_local")).toBe(true);
    expect(runnerSwitchable("agy_local")).toBe(false);
    expect(runnerSwitchable("paperclip_runner")).toBe(false);
    expect(runnerSwitchable(null)).toBe(false);
  });

  it("puts claude, codex and agy first, in that order", () => {
    const choices = [{ type: "gemini_local" }, { type: "agy_local" }, { type: "codex_local" }, { type: "pi_local" }, { type: "claude_local" }];
    const { ours, others } = splitAutomaxAdapters(choices);
    expect(ours.map(choice => choice.type)).toEqual(["claude_local", "codex_local", "agy_local"]);
    expect(others.map(choice => choice.type)).toEqual(["gemini_local", "pi_local"]);
  });

  it("renders a visible picker that reports the chosen runner", () => {
    const onChange = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<RunnerPicker value="legacy" onChange={onChange} />));
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map(radio => radio.textContent)).toEqual(["Legacy", "Paperclip Runner", "Auto"]);
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
    act(() => radios[1].click());
    expect(onChange).toHaveBeenCalledWith("paperclip");
    act(() => root.unmount());
    host.remove();
  });
});
