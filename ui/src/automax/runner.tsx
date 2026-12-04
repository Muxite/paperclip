// automax patch: visible runner choice. Upstream only sets the runner from the
// ?runner= URL param and defaults to "auto". Keep automax UI additions in this
// folder so the patch branch stays a few small hook-in lines upstream.
import type { AgentRunnerChoice } from "@paperclipai/shared";
import { cn } from "@/lib/utils";

/** Harnesses the server can run on either the Legacy CLI runner or Paperclip Runner. */
export const RUNNER_SWITCHABLE_ADAPTERS = ["claude_local", "codex_local", "opencode_local", "pi_local", "cursor_cloud"];

/**
 * Whether automax behaviour is on. Upstream's own tests pin upstream defaults, so they
 * run with the patch off and keep checking the code under it; our tests turn it on.
 */
export function automaxPatch(): boolean {
  return import.meta.env.MODE !== "test" || (globalThis as { __AUTOMAX_PATCH__?: boolean }).__AUTOMAX_PATCH__ === true;
}

/** automax default: Legacy runs the CLI in place, which is what our machine shim expects. */
export function automaxDefaultRunner(): AgentRunnerChoice {
  return automaxPatch() ? "legacy" : "auto";
}

export function runnerSwitchable(adapterType: string | null | undefined) {
  return automaxPatch() && RUNNER_SWITCHABLE_ADAPTERS.includes(adapterType ?? "");
}

const OPTIONS: { value: AgentRunnerChoice; label: string; hint: string }[] = [
  { value: "legacy", label: "Legacy", hint: "Runs the CLI directly (in place, works with machine shims)" },
  { value: "paperclip", label: "Paperclip Runner", hint: "Paperclip's managed runner process" },
  { value: "auto", label: "Auto", hint: "Let Paperclip decide per environment" },
];

export function RunnerPicker({ value, onChange, disabled, className }: {
  value: AgentRunnerChoice;
  onChange: (runner: AgentRunnerChoice) => void;
  disabled?: boolean;
  className?: string;
}) {
  const current = OPTIONS.find(option => option.value === value) ?? OPTIONS[0];
  return (
    <div className={cn("space-y-1.5", className)} data-automax="runner-picker">
      <div role="radiogroup" aria-label="Runner" className="inline-flex rounded-md border border-border p-0.5">
        {OPTIONS.map(option => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "rounded px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              value === option.value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-accent",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{current.hint}</p>
    </div>
  );
}

/** automax's own drivers, shown first on the New agent adapter step. */
export const AUTOMAX_ADAPTERS = ["claude_local", "codex_local", "agy_local"];

/** Split the adapter choices into ours (in AUTOMAX_ADAPTERS order) and the rest. */
export function splitAutomaxAdapters<T extends { type: string }>(choices: T[]): { ours: T[]; others: T[] } {
  if (!automaxPatch()) return { ours: [], others: choices };
  const ours = AUTOMAX_ADAPTERS.flatMap(type => choices.filter(choice => choice.type === type));
  return { ours, others: choices.filter(choice => !AUTOMAX_ADAPTERS.includes(choice.type)) };
}
