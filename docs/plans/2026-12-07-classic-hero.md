# CMS-managed classic homepage hero

## Goal and constraints

Keep the legacy VI/EN homepage appearance while making its five images and fixed
copy editable in Hero Slider. Work from `origin/main` at `9ff7174`; no migration,
changes to migration 007, `ops/` edits, rebases, force-pushes or PR creation.

## Implementation tasks

1. Extract the legacy markup into shared Classic rendering. Extend the backend
   and frontend layout contracts, registry and settings validation. Keep the
   brand mark in `site/pages/classic-hero.tsx`, reached through `src/platform/pages/`;
   provide the corresponding blank-site entry point. Preserve the legacy image
   carousel, title line/accent treatment, fixed first-slide copy and locale fallback.
2. Extend `ResponsiveImage`, responsive manifest decoding and the build plugin
   for public references and viewport-specific sources. Configure a byte-checked
   `/share-home.jpg` alias to the existing desk image and variants.
3. Add the Classic admin card, thumbnail, preview and title help in
   `src/features/admin/content/homepage/`.
4. Add `site/homepage-hero.seed.json`; compile its optional payload during content
   seed generation and pass it through the existing content CLI. Extend
   `backend/src/content/seed.ts` to insert the canonical enabled block and five
   active slides atomically, only if that block does not exist. Serialize seed
   writers without changing migration metadata or existing content.
5. Extend seed and actual pre-classic rollback regressions. Document the import,
   responsive alias and unknown-layout rollback behavior.

## Checks and evidence

- Unit coverage: Classic title/copy/timing/settings, responsive aliases and
  art direction, layout card, site-boundary and frozen legacy markup.
- Seed coverage: first run, concurrent/replayed seed, existing block, edits,
  deleted slides, blank site and invalid-input rollback.
- `npm run check`; `node scripts/check.mjs blank-site`;
  `node scripts/check.mjs e2e hero`.
- Hero E2E: change Classic to Split and change appearance settings in admin;
  verify the public homepage refreshes through its existing no-cache fetch;
  disable every slide and verify legacy fallback.
- Run against the actual built `9ff7174` rollback artifact, checking the public
  API's safe failure and VI/EN homepage fallback without modifying stored rows.
- Capture the official VI pixel/DOM gate and equivalent EN evidence at
  1920/768/390 with active seeded slides. Do not weaken frozen comparisons or
  approve a new producer-bound transport ledger without explicit approval.
- Save public and admin screenshots and logs in
  `/home/ubuntu/repos/classic-hero-evidence/`; commit implementation by task and
  push only after acceptance passes. No production or deployment action.
