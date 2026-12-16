# automax patch branch

Branch `automax` = upstream release tag + a few small commits. Kept small so it rebases.

- Base: `v2026.1202.0` (the npm release jifan runs).
- New code lives in `ui/src/automax/`; upstream files get one-line hook-ins marked `automax patch`.
- `automaxPatch()` is off under upstream's tests, so their defaults stay checked; our tests
  (`ui/src/automax/*.test.tsx`, the `automax:` cases in `AgentConfigForm.render.test.tsx`) turn it on.

Rebase onto a new release:

    git fetch origin --tags && git rebase --onto vNEW v2026.1202.0 automax

Deploy: `~/projects/automax/scripts/paperclip-deploy`. It swaps the UI, overlays only the
shared/server files changed since the base tag on the npm install, and restarts Paperclip once no
agent run is active. `--rollback` restores upstream files.

Phone density (`ui/src/automax/density.ts`, `dense.css`): the header's text-size button sets a
root font size (XS/S/M, or L = upstream) and a condensed font, saved in localStorage. Phones
default to S. Dense levels wrap `truncate` titles to 3 lines, shrink touch floors and rows, and
hide pin/drag handles (L brings them back). Titles render "[slug]" as a chip and drop "(due none)".
