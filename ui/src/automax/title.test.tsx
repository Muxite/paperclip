import { describe, expect, it } from "vitest";
import { nameHue, splitTitle } from "./title";

describe("splitTitle", () => {
  it("pulls the slug out and drops (due none)", () => {
    expect(splitTitle("[board-four-looks] carousel elegant: why the plane skit got 1.6M views (due none)"))
      .toEqual({ lead: "", slug: "board-four-looks", text: "carousel elegant: why the plane skit got 1.6M views" });
  });
  it("finds a slug after a short lead-in", () => {
    expect(splitTitle("Review “[wakeup-christmas] reel: finger-snap wake (due none)”"))
      .toEqual({ lead: "Review “", slug: "wakeup-christmas", text: "reel: finger-snap wake”" });
  });
  it("leaves plain titles alone", () => {
    expect(splitTitle("Wonhee daily status")).toEqual({ lead: "", slug: null, text: "Wonhee daily status" });
    expect(splitTitle("Fix [object] parsing")).toEqual({ lead: "Fix ", slug: "object", text: "parsing" });
  });
  it("keeps a due date that is set", () => {
    expect(splitTitle("ship it (due 2026-12-20)").text).toBe("ship it (due 2026-12-20)");
  });
});

describe("nameHue", () => {
  it("is stable and case-insensitive", () => {
    expect(nameHue("wonhee-lead")).toBe(nameHue("Wonhee-Lead"));
    expect(nameHue("wonhee-lead")).not.toBe(nameHue("forge-lead"));
  });
});
