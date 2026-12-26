// automax patch (AUT-491): replays AUT-409's wake history (147 failed runs, one error) and checks the stop.
import { describe, expect, it } from "vitest";
import { classifyAutomaticRunOutcome, type AutomaticRunOutcomeRules } from "./automatic-run-brake.js";
import { SAME_FAILURE_STOP_RUNS, sameFailureLoop, type SameFailureRun } from "./same-failure-loop.js";

const CREDITS = "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.";
const failed = (error = CREDITS): SameFailureRun => ({ status: "failed", errorCode: "adapter_failed", error });
const succeeded: SameFailureRun = { status: "succeeded", errorCode: null, error: null };

// Runs newest first, as the DB returns them. Returns how many runs had finished when the loop stopped.
function replay(runs: SameFailureRun[]) {
  for (let n = 1; n <= runs.length; n++) {
    if (sameFailureLoop(runs.slice(0, n))) return n;
  }
  return null;
}

describe("sameFailureLoop", () => {
  it("stops AUT-409's history after exactly five identical failed runs", () => {
    const history = Array.from({ length: 147 }, () => failed());
    expect(replay(history)).toBe(SAME_FAILURE_STOP_RUNS);
    expect(sameFailureLoop(history.slice(0, 5))).toEqual({ errorCode: "adapter_failed", error: CREDITS });
  });

  it("does not stop on four identical runs", () => {
    expect(sameFailureLoop(Array.from({ length: 4 }, () => failed()))).toBeNull();
  });

  it("one different error in between resets the count", () => {
    const history = [...Array.from({ length: 4 }, () => failed()), failed("Adapter timed out"), ...Array.from({ length: 4 }, () => failed())];
    expect(replay(history)).toBeNull();
    expect(sameFailureLoop(history)).toBeNull();
  });

  it("a successful run in the newest five breaks the streak", () => {
    expect(sameFailureLoop([failed(), failed(), failed(), failed(), succeeded, failed()])).toBeNull();
    expect(sameFailureLoop([succeeded, ...Array.from({ length: 5 }, () => failed())])).toBeNull();
  });

  it("a failure with no error code never counts as a loop", () => {
    expect(sameFailureLoop(Array.from({ length: 5 }, () => ({ status: "failed", errorCode: null, error: "x" })))).toBeNull();
  });
});

describe("quota refusals count as failed before starting in the brake", () => {
  const rules: AutomaticRunOutcomeRules = {
    isTransientSetupCode: () => false,
    hasNativePreDispatchFailureRecord: () => false,
    listPersonOriginSourceRunIds: async () => [],
  };
  const facts = (error: string | null) => ({
    status: "failed", errorCode: "adapter_failed", runtimeMode: "legacy", executionStage: "dispatching",
    startedAt: new Date(), hasOutput: false, providerWorkStarted: null, error,
  });

  it("classifies an out-of-credits refusal as failed_before_starting", () => {
    expect(classifyAutomaticRunOutcome(facts(CREDITS), rules)).toBe("failed_before_starting");
  });

  it("leaves other adapter failures healthy", () => {
    expect(classifyAutomaticRunOutcome(facts("Adapter crashed mid-run"), rules)).toBe("healthy");
  });
});
