# automax patch branch

Branch `automax` = upstream release tag + a few small commits. Kept small so it rebases.

- Base: `v2026.1202.0` (the npm release jifan runs).
- New code lives in `ui/src/automax/`; upstream files get one-line hook-ins marked `automax patch`.
- `automaxPatch()` is off under upstream's tests, so their defaults stay checked; our tests
  (`ui/src/automax/*.test.tsx`, the `automax:` cases in `AgentConfigForm.render.test.tsx`) turn it on.

Rebase onto a new release:

    git fetch origin --tags && git rebase --onto vNEW v2026.1202.0 automax

Deploy (UI only, no restart): `~/projects/automax/scripts/paperclip-ui-deploy`.
