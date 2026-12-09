# Hero Slider: Classic settings, hero permissions, slide designer

Owner: Minh (BiBi Studio). Users: admins and staff with permission. Minh delegated all how-decisions ("toàn quyền tới khi deploy"); calls below are Devin's.

## Intent
Staff design the homepage hero themselves without a developer, without breaking the site on phones (most traffic is mobile), and with access controlled per action. Code stays clean, reusable for other sites (core in `src/`, `backend/`; site values in `site/`), and blank-site compatible.

## Goals / non-goals / anti-goals
- Goals: (1) Classic honors every slider setting the other layouts honor; (2) hero gets its own permission resource with fine actions; (3) a per-slide designer: every element's text, visibility, position and style is editable, with a mobile override.
- Non-goals: free-form drag canvas, arbitrary CSS text, draft/published copies, version restore, multi-page builder, new blocks beyond hero.
- Anti-goals: a design that looks fine on desktop and broken at 390/320px; any change to the current live homepage pixels when nobody edits anything; raw CSS/HTML injection; a second source of truth for slide copy.

## Approaches (designer)
- A. Absolute positions per breakpoint (Slider Revolution, Smart Slider 3): most freedom, each slide edited 3 times, mobile easily forgotten.
- B. 3x3 placement grid + bounded style tokens + optional mobile override (Shopify theme editor, Webflow-like): **chosen**. Hard to break mobile, small validated schema, clean renderer.
- C. Single scaled canvas (Canva): text unreadable on phones.

## PR 1 — Classic settings parity
- No schema change. Classic reads `effect`, `alignH`, `alignV` like other layouts; admin enables those controls for Classic.
- `effect=fade` on Classic keeps today's legacy 1800ms crossfade + parallax (so current production — Classic/Fade/left/center — stays pixel-identical and the VI gate keeps matching). `slide`, `zoom`, `parallax` use the shared CMS effect implementations/durations.
- `alignH`/`alignV` position Classic's copy column content; defaults (left/center) equal today's look.
- Classic keeps copy from the first slide (its defining trait); images rotate.
- Tests: unit per setting on Classic; e2e that changing each setting in admin changes the public Classic hero; pixel gate unchanged for defaults; cold-cache flicker matrix still passes for Classic with non-default effects.

## PR 2 — Hero permissions
- New registry resource `hero` with actions: `view`, `create`, `update` (slide content), `design` (layout settings + slide designer), `publish` (active toggle, schedule, block enable, import defaults), `delete`.
- Backend routes/services enforce `hero.*` instead of `homepage.*` for hero operations (transactional principal recheck kept). Media list/upload accepts the hero equivalents.
- Data migration: every role that holds `homepage.X` gets the mapped `hero.*` (update → update+design+publish), so nobody loses access on deploy; idempotent.
- Admin: role editor shows the new resource with Vietnamese labels; hero UI hides/disables controls per action (e.g. without `publish` the active switch and schedule are read-only; without `design` the Thiết kế tab and layout page are hidden). Admin module manifest owns the `hero` resource.
- Tests: backend permission matrix per route/action, migration test, admin gating tests, blank-site.

## PR 3 — Slide designer (layout "Tự thiết kế" / custom)
- New 7th layout `custom`. The other 6 layouts are untouched. In `custom`, each slide renders from its `design`.
- Migration adds nullable `design jsonb` on `hero_slides` (version field `v:1`). Null → a default design generated from the slide's existing fields.
- Design schema (strict, validated server + client):
  - slide: `overlay {color hex, opacity 0–0.8}`, `contentWidth` (sm|md|lg|full), `padding` (sm|md|lg), `imageFit` focal kept from slide.
  - `elements[]` (max 12), each `{id, type, visible, place, mobile?, style}`:
    - type: `title|subtitle|description|primary|secondary` (text bound to the slide's existing VI/EN fields — single source of copy) or `text|badge` (own `text`/`textEn`, max 300).
    - `place`: grid cell `tl|tc|tr|ml|mc|mr|bl|bc|br`; elements in the same cell stack in list order.
    - `mobile` optional override: `{place?, visible?, size?, align?}`; otherwise mobile stacks all elements in one column at the desktop cell's vertical band.
    - style tokens: `font` (site font keys from `site/`), `size` (xs..4xl scale → clamp() per breakpoint), `weight` (400–800), `color` hex, `uppercase`, `tracking` (tight|normal|wide), `align` (left|center|right); buttons add `variant` (solid|outline|ghost|link), `bg`, `fg`, `radius` (none|sm|full).
- Renderer: `src/components/hero/custom/` — pure mapping from tokens to class names/CSS variables (no inline arbitrary CSS); shares `useHeroSlider`, controls, readiness, effects, image pipeline, tracking.
- Editor: slide editor gets tab "Thiết kế" (needs `hero.design`): element list (add, reorder, show/hide, delete), property panel, 3x3 grid picker, Desktop/Mobile toggle for overrides, "Khôi phục mặc định", existing live preview iframe at 1920/768/390 (preview uses the block's saved layout when it is `custom`).
- Tests: schema validation (server + client), renderer snapshot per token, mobile fallback, e2e editing a design changes public hero at 1440/390/320, no overflow at 320, blank-site.

## Constraints
- No force-push/rebase on pushed branches (Lovable). Read docs/build-and-deploy.md before deploy.
- New text keys added to every locale + blank site fixture.
- No new runtime libraries unless clearly needed.
- Each PR: `npm run check`, `node scripts/check.mjs blank-site`, hero e2e, VI gate; screenshots as evidence; merge + deploy after green CI (authorized).

## Left to the builder
File/component names, exact token→CSS values, migration numbering, test structure.
