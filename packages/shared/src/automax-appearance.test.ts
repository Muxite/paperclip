// automax patch: shapes and extra palettes.
import { describe, expect, it } from "vitest";
import { AGENT_PALETTE_IDS, agentAppearanceSchema, agentAvatarUrl, appearanceForPalette, legacyAgentAppearance } from "./agent-appearance.js";
import { AUTOMAX_COLORS, AUTOMAX_PALETTE_ID_TUPLE, LEGACY_PALETTE_COUNT } from "./automax-appearance.js";
import { characterDefinition } from "./cliplab/definition.js";
import { renderAgentSvg } from "./cliplab/static.js";

describe("automax appearance", () => {
  it("appends palettes after upstream's, each with colours", () => {
    expect(AGENT_PALETTE_IDS.slice(0, LEGACY_PALETTE_COUNT)).toContain("ultraviolet-tide");
    expect(AGENT_PALETTE_IDS.slice(LEGACY_PALETTE_COUNT)).toEqual([...AUTOMAX_PALETTE_ID_TUPLE]);
    expect(Object.keys(AUTOMAX_COLORS)).toEqual([...AUTOMAX_PALETTE_ID_TUPLE]);
  });

  it("keeps the legacy id hash on upstream's 17 palettes", () => {
    for (const id of ["agent", "00000000-0000-4000-8000-000000000001", "a1b2c3", "zz-top"]) {
      expect(AGENT_PALETTE_IDS.indexOf(legacyAgentAppearance(id).paletteId)).toBeLessThan(LEGACY_PALETTE_COUNT);
    }
  });

  it("stores a shape only when it is not the default", () => {
    expect(appearanceForPalette("ruby")).toEqual({ schemaVersion: 1, characterVersion: "cap-v1", paletteId: "ruby" });
    expect(appearanceForPalette("ruby", "cap")).not.toHaveProperty("shape");
    expect(agentAppearanceSchema.parse(appearanceForPalette("glacier", "sphere")).shape).toBe("sphere");
    expect(agentAppearanceSchema.safeParse({ ...appearanceForPalette("glacier"), shape: "cube" }).success).toBe(false);
  });

  it("puts the shape in the avatar URL so cached images differ", () => {
    expect(agentAvatarUrl(appearanceForPalette("ruby"))).not.toContain("shape=");
    expect(agentAvatarUrl(appearanceForPalette("ruby", "capsule"))).toContain("&shape=capsule");
  });

  it("draws each shape in the chosen colours", () => {
    const definition = characterDefinition(appearanceForPalette("midnight-ink", "sphere"));
    expect(definition.character).toMatchObject({ shape: "sphere", color: "#1b1f3b", color2: "#6c7cff" });
    expect(characterDefinition(appearanceForPalette("bubblegum-sky")).character.shape).toBe("cap");
    const svgs = (["cap", "capsule", "sphere"] as const).map(shape => renderAgentSvg(appearanceForPalette("ruby", shape), 64, 1));
    expect(new Set(svgs).size).toBe(3);
  });
});
