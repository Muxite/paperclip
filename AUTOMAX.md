# automax patch branch

Branch `automax` = upstream release tag + a few small commits. Kept small so it rebases.

- Base: `v2026.1202.0` (the npm release the operator's server runs).
- New code lives in `ui/src/automax/`; upstream files get one-line hook-ins marked `automax patch`.
- `automaxPatch()` is off under upstream's tests, so their defaults stay checked; our tests
  (`ui/src/automax/*.test.tsx`, the `automax:` cases in `AgentConfigForm.render.test.tsx`) turn it on.

Rebase onto a new release:

    git fetch origin --tags && git rebase --onto vNEW v2026.1202.0 automax

Deploy: `scripts/paperclip-deploy` in the automax repo. It swaps the UI, overlays only the
shared/server files changed since the base tag on the npm install, and restarts Paperclip once no
agent run is active. `--rollback` restores upstream files.

Phone density (`ui/src/automax/density.ts`, `dense.css`): the header's text-size button sets a
root font size (XS/S/M, or L = upstream) and a condensed font, saved in localStorage. Phones
default to S. Dense levels wrap `truncate` titles to 3 lines, shrink touch floors and rows, and
hide pin/drag handles (L brings them back). Titles render "[slug]" as a chip and drop "(due none)".

Departments (`ui/src/automax/departments.ts`, `DepartmentChart.tsx`, hook in `pages/OrgChart.tsx`): once the
automax company sync writes `metadata.automax` on agents, the org view draws each department as a coloured box
with its own reporting tree, side by side (one column on phones), plus guidance lines (reviews, approves,
consults, feeds into, any new kind) as dashed curves with a legend that toggles each kind; hover or tap a card
lights its lines. No migration: departments and edges live in agent metadata (automax docs/ORG.md).

Sketch pad (`ui/src/automax/sketch/`): Excalidraw in the task composer's add menu. Sketches live in
an IndexedDB library (`store.ts`): autosaved 0.5 s after each change, a crash copy in localStorage
when the tab hides, kept after attaching, and reopened from History. Each sketch keeps thinned
snapshots (all of the last 30 min, then one per 10 min for a day, then hourly, max 80; Attached and
"Before clear/restore/layout" snapshots outlive autosaves). Clear, Restore, layout changes and
+Panel go through Excalidraw's undo stack, so Ctrl+Z backs out of them. Storyboard layouts are a
grid of Excalidraw frames; the note sent to the agent lists panels in reading order with the
caption typed under each one.
