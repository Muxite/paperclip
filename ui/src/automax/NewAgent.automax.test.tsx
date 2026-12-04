// @vitest-environment jsdom
// automax patch: the New agent form with the patch on (upstream's NewAgent.test.tsx runs it off).
import { act } from "react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, container, click, connect, render } from "../pages/NewAgent.test-support";

const flag = globalThis as { __AUTOMAX_PATCH__?: boolean };
beforeAll(() => { flag.__AUTOMAX_PATCH__ = true; });
afterAll(() => { delete flag.__AUTOMAX_PATCH__; });

function picker() {
  return container.querySelector('[role="radiogroup"][aria-label="Runner"]');
}

describe("automax New agent runner", () => {
  it("shows the picker, defaults to Legacy and hires on Legacy", async () => {
    await render("codex_local");
    expect(picker()).toBeTruthy();
    expect(picker()!.querySelector('[aria-checked="true"]')?.textContent).toBe("Legacy");
    expect(api.create.mock.calls[0][1]).toMatchObject({ adapterType: "codex_local", runner: "legacy" });
    await connect("OpenAI");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1]).toMatchObject({ adapterType: "codex_local", runner: "legacy" });
  });

  it("lets the person pick Paperclip Runner instead", async () => {
    await render("codex_local");
    const paperclip = [...picker()!.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(b => b.textContent === "Paperclip Runner")!;
    await act(async () => paperclip.click());
    expect(picker()!.querySelector('[aria-checked="true"]')?.textContent).toBe("Paperclip Runner");
    await connect("OpenAI");
    await click("Finish setup");
    expect(api.hire.mock.calls[0][1]).toMatchObject({ runner: "paperclip" });
  });

  it("has no picker for adapters with a single runner", async () => {
    await render("gemini_local");
    expect(picker()).toBeNull();
  });
});
