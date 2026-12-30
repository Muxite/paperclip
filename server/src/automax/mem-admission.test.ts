// automax (AUT-1497): admission above the floor of five by free memory.
import { afterEach, expect, it } from "vitest";
import { automaxEffectiveLimit, automaxReservationGiB, setMemAvailReader } from "./host-run-cap.js";

afterEach(() => setMemAvailReader(null));
const free = (g: number | null) => setMemAvailReader(() => g);

it("never goes below the floor, whatever memory says", () => {
  free(0);
  for (let running = 0; running < 5; running++) expect(automaxEffectiveLimit(5, running, 3, {})).toBe(5);
});

it("at the floor, one more starts while free memory covers reservation plus headroom", () => {
  free(13); expect(automaxEffectiveLimit(5, 5, 3, {})).toBe(6);   // 13-10 >= 3
  free(12.9); expect(automaxEffectiveLimit(5, 5, 3, {})).toBe(5); // short: held
  free(36); expect(automaxEffectiveLimit(5, 7, 3, {})).toBe(8);
});

it("stops at the ceiling", () => {
  free(100);
  expect(automaxEffectiveLimit(5, 9, 3, {})).toBe(10);
  expect(automaxEffectiveLimit(5, 10, 3, {})).toBe(10);
  expect(automaxEffectiveLimit(5, 6, 3, { AUTOMAX_MAX_LOCAL_RUNS_CEILING: "6" })).toBe(6);
});

it("AUTOMAX_MEM_ADMISSION=0 reverts to the fixed floor", () => {
  free(100); expect(automaxEffectiveLimit(5, 5, 3, { AUTOMAX_MEM_ADMISSION: "0" })).toBe(5);
});

it("an unreadable memory reading keeps the floor", () => {
  free(null); expect(automaxEffectiveLimit(5, 5, 3, {})).toBe(5);
});

it("reservation per adapter, overridable", () => {
  expect(automaxReservationGiB("codex_local", {})).toBe(2);
  expect(automaxReservationGiB("claude_local", {})).toBe(3);
  expect(automaxReservationGiB("x", { AUTOMAX_RUN_RESERVATION_GIB: "4" })).toBe(4);
});
