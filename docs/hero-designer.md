# Hero designer v1

The seventh layout, **Tự thiết kế**, renders a strict per-slide token model.
Existing six layouts and null-design slides are unchanged. Null design in Custom
binds the five default elements to the existing localized slide fields; changing
copy never requires copying it into design JSON. Custom text/badges alone own
`text`/`textEn`. English empty values fall back to Vietnamese and retain `lang=vi`.

`backend/src/homepage/design.ts` is shared by the server, client API validator,
preview validation and designer. Unknown/nested keys, arbitrary colors/fonts,
duplicate IDs, more than 12 elements and custom text over 300 characters are
rejected. Font keys are bounded site CSS roles exposed by `src/platform/site.ts`;
the editor uses that registry, never font-family strings or downloadable URLs.
The renderer maps validated values only to classes and CSS custom properties.
Bound CTA links use the existing safe localized URL and tracking pipeline.

Desktop has nine cells. Equal-cell elements retain list order. Below 768px each
vertical band becomes one column, including overridden mobile bands. An explicit
mobile column supplies its corresponding alignment unless mobile alignment is
also set. Visibility, size and alignment inherit desktop values unless overridden.
Clearing mobile overrides restores inheritance. Grid height is rem-based, never
dependent on an auto-growing preview iframe's viewport height. Bottom content
reserves space for the shared Halo controls, including focused mobile pause.

Design writes require transactional `hero.view` + `hero.design`; unchanged full
payloads and omitted designs preserve saved JSON for content-only/publish-only
writers. Normal content and publication changes retain their existing permissions.
The tab is hidden without design permission. A saved Custom block previews as
Custom; the designer tab also previews Custom before changing a different saved
layout. Admin remains Vietnamese-only; no public translation keys were added.

## Migration and guarded rollback

008 adds nullable `hero_slides.design` plus additive
`page_blocks.custom_layout_revision INT UNSIGNED NULL`. New Custom blocks store
the **old valid `fullwidth` setting** and the current block revision as a marker.
Custom is effective only while marker and revision match. The previous backend
increments revision on settings saves, invalidating Custom even when saving
Fullwidth. New slide-order writes carry a valid marker forward atomically.
The new DTO exposes `custom`; the preceding binary ignores both new columns and
keeps rendering Fullwidth with the same bound VI/EN copy. New/old content writers
do not erase design. Legacy settings saves survive roll-forward.
Import defaults and fresh seeds use the same compatible storage.

The migration ledger advances 007→008, but content **capability remains 8**,
not 9: the repository already separates API capability from ordered DDL prefixes
and trusts a newer completed additive migration on older releases. Identity stays
5. No compatibility ceiling override, schema bridge or identity migration is used.
Tests exercise the prior backend's readiness, status, public DTO projection and
seed against the migrated database, plus old/new host metadata compatibility.
Rollback leaves design/marker intact and does not down-migrate or reseed.

**Deploy order:** after merge, use the existing reviewed-merge-SHA/checksum bootstrap
procedure in `build-and-deploy.md` to install the updated host tool inventory
(`ops/content-metadata.cjs` must recognize 008). Old seven-file host tools reject
the candidate before activation; application upload does not replace tools.
Updated tools still accept the previous seven-file release. Then verify paired
DB/private-media backup, migrate→status complete→seed→activate/probe through the
existing deploy lifecycle. On interrupted DDL, inspect and explicitly resume the
dirty migration under the existing recovery procedure before activation/rollback;
never remove the dirty ledger row or bypass readiness. After completion the previous
release remains a guarded rollback target at capability 8. No production operation
was performed while implementing this feature.

## Checks

`npm run check`, `node scripts/check.mjs blank-site`, backend Hero/homepage tests,
and uninterrupted `node scripts/check.mjs e2e hero` cover validation, permissions,
editor interactions, mobile placement/overflow and Custom × four effects at
1440/390. The optional `BIBI_DESIGN_PREVIOUS_BACKEND` points at the previous built
backend for the actual old-binary regression. VI approval changes are restricted
to producer/transport binding; pixel/DOM/geometry expectations stay frozen.

Evidence belongs in `/home/ubuntu/repos/hero-redesign-evidence/builder/pr3/`.
