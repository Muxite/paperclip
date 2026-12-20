import { describe, expect, it } from "vitest";
import { assertLowTrustWorkspaceIsolation } from "./low-trust-runtime-containment.js";
import type { TrustPresetResolution } from "./trust-preset-resolver.js";

// automax patch: external controllers (Muse, Dot, Grok) run in private controller storage, so the
// isolated-workspace and sandbox-driver requirements do not apply to them; the trust boundary still does.
const companyId = "company-1";
const lowTrust = (projectIds: string[]): TrustPresetResolution => ({
  kind: "low_trust_review",
  preset: "low_trust_review",
  boundary: { mode: "low_trust_review", companyId, projectIds },
  sourcePresets: {},
} as unknown as TrustPresetResolution);
const inBoundary = { companyId, id: "issue-1", projectId: "ask-muse" };
const base = {
  resolution: lowTrust(["ask-muse"]),
  isolatedWorkspacesEnabled: false,
  effectiveExecutionWorkspaceMode: "shared_workspace",
  selectedEnvironmentDriver: "sandbox",
  issue: inBoundary,
};

describe("assertLowTrustWorkspaceIsolation", () => {
  it("still requires isolated workspaces for ordinary low-trust runs", async () => {
    await expect(assertLowTrustWorkspaceIsolation(base)).rejects.toThrow(/isolated workspaces to be enabled/);
    await expect(assertLowTrustWorkspaceIsolation({ ...base, isolatedWorkspacesEnabled: true }))
      .rejects.toThrow(/isolated execution workspace/);
  });

  it("lets an external controller with private storage pass without an isolated workspace", async () => {
    await expect(assertLowTrustWorkspaceIsolation({ ...base, privateControllerStorage: true })).resolves.toBeUndefined();
  });

  it("lets an external controller run without a sandbox driver (nothing executes on the host)", async () => {
    await expect(assertLowTrustWorkspaceIsolation({ ...base, privateControllerStorage: true, selectedEnvironmentDriver: "local" }))
      .resolves.toBeUndefined();
  });

  it("still requires a sandbox driver for ordinary low-trust runs", async () => {
    await expect(assertLowTrustWorkspaceIsolation({
      ...base, isolatedWorkspacesEnabled: true, effectiveExecutionWorkspaceMode: "isolated_workspace", selectedEnvironmentDriver: "local",
    })).rejects.toThrow(/sandbox environment driver/);
  });

  it("keeps the trust boundary for external controllers", async () => {
    await expect(assertLowTrustWorkspaceIsolation({
      ...base, privateControllerStorage: true, issue: { companyId, id: "issue-2", projectId: "other" },
    })).rejects.toThrow(/outside the active trust boundary/);
  });

  it("keeps denied presets denied for external controllers", async () => {
    await expect(assertLowTrustWorkspaceIsolation({
      ...base, privateControllerStorage: true,
      resolution: { kind: "denied", reason: "missing_low_trust_boundary_scope", source: null, detail: "denied", sourcePresets: {} } as unknown as TrustPresetResolution,
    })).rejects.toThrow(/denied/);
  });
});
