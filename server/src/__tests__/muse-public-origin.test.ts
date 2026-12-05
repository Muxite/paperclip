import { afterEach, describe, expect, it, vi } from "vitest";
import { musePublicOrigin } from "../services/muse-setup.js";

describe("musePublicOrigin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the auth base URL when no Muse-only origin is set", () => {
    vi.stubEnv("PAPERCLIP_MUSE_PUBLIC_URL", "");
    expect(musePublicOrigin("https://private.example.ts.net")).toBe("https://private.example.ts.net");
  });

  it("prefers PAPERCLIP_MUSE_PUBLIC_URL over the auth base URL", () => {
    vi.stubEnv("PAPERCLIP_MUSE_PUBLIC_URL", "https://bridge.example.ts.net/");
    expect(musePublicOrigin("https://private.example.ts.net")).toBe("https://bridge.example.ts.net");
  });

  it("still rejects a non-HTTPS or path-bearing Muse origin", () => {
    vi.stubEnv("PAPERCLIP_MUSE_PUBLIC_URL", "http://bridge.example.ts.net");
    expect(() => musePublicOrigin("https://private.example.ts.net")).toThrow();
    vi.stubEnv("PAPERCLIP_MUSE_PUBLIC_URL", "https://bridge.example.ts.net/api");
    expect(() => musePublicOrigin("https://private.example.ts.net")).toThrow();
  });
});
