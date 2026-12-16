// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDensity, currentDensity, DENSITY_KEY, setDensity } from "./density";
import { shortModel } from "./agentIdentity";

function phone(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches, media: query, addEventListener() {}, removeEventListener() {} }));
}

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); document.documentElement.removeAttribute("style"); });

describe("density", () => {
  it("defaults to dense on phones and upstream size on desktop", () => {
    phone(true);
    expect(currentDensity()).toBe("s");
    phone(false);
    expect(currentDensity()).toBe("normal");
  });
  it("keeps the stored choice and sets the root size", () => {
    phone(true);
    setDensity("xs");
    expect(localStorage.getItem(DENSITY_KEY)).toBe("xs");
    expect(document.documentElement.dataset.axDensity).toBe("xs");
    expect(document.documentElement.style.fontSize).toBe("11.5px");
    setDensity("normal");
    applyDensity();
    expect(document.documentElement.style.fontSize).toBe("");
  });
});

describe("shortModel", () => {
  it("shortens model ids to a tag", () => {
    expect(shortModel("claude-haiku-4-5-20251001")).toBe("haiku 4.5");
    expect(shortModel("claude-opus-5-5")).toBe("opus 5.5");
    expect(shortModel("openai/gpt-5.1-codex")).toBe("gpt-5.1-codex");
    expect(shortModel(null)).toBe("");
  });
});
