# PR3 Vietnamese identity contract

The application baseline is merged main `35158f94d09f97bdb15a02829b3c1f1c10dc50a0`, not a candidate build. `vi-baseline.json` pins every response, server/client head, root DOM, full geometry sequence and complete PNG byte digest from two independently navigated main controls. It does not replace or update any PR2 fixture.

The normal 30 states cover ten route types at 412×823 and 1440×1000. An opt-in desktop home `language` state also opens the header selector; the existing mobile `menu` state covers the drawer. Default PR2 captures/comparisons are unchanged. PR3 uses a 1000ms clock-pause margin to avoid the existing 100ms cross-process race under load; application timers are untouched.

## Exact future selector delta

The only permitted DOM change is the inactive English row:

- Change its `div` to `button type="button"`, preserving existing attributes, flag, English label and inner markup.
- Remove `opacity-60`; append `w-full text-left` to retain full row width and alignment.
- Remove the English row's Soon badge. Do not change the active VI row, trigger, wrapper, spacing or any other content.

Both literal before/after rows are retained in the fixture for review. Counterfactual reference frames are rendered **on main**, not copied from a candidate. Before recording them the capture asserts exact inverse DOM replacement, identical geometry of every node outside that row, and zero changed pixels outside its original rectangle. The comparison accepts only the entire original or entire pre-rendered reference DOM/geometry/PNG triple. There is no rectangle mask, threshold, crop or candidate-derived expectation. Mixed states fail; changed baseline bytes fail even when the candidate shares the same odd shape. References do not prove navigation or enable the production selector; Task 11 must implement and test that separately.

## Exact future publication delta

`--pr3-publication withheld` (the default) permits no alternates. `published` requires exactly three adjacent links immediately after the unchanged VI canonical on every explicitly listed eligible path: `vi`, `en`, `x-default`, in that order. The origin and eight eligible visual paths are frozen independently of candidate metadata. Blog copies/listings and other ineligible paths never gain an EN cluster. Raw availability/publication remains the existing policy's responsibility; unit fixtures cover published/unpublished and ready/unready cases.

`withoutPublication()` strips only those literal links, with the existing server marker/newline or client serialization, before the unchanged strict identity checks. Canonical, language, robots, title, description, OG/Twitter, JSON-LD, node order and all non-head bytes receive no new exemption. The HTTP gate composes this with the frozen PR2 `assertViIdentity`; PR2 fixture hashes and VI header/status/body assertions remain intact. Unexpected asset additions fail in PR3 mode; removals still require the existing explicit declaration.

## Evidence and commands

Raw main controls, full counterfactual frames, geometry, build/seed/font/Chrome identities and logs are archived under `/home/ubuntu/repos/seo-audit-artifacts/i18n/pr3/task-1/`. This fixture stores their immutable hashes, not machine-specific artifact paths or test DB credentials. The capture generator refuses to overwrite a frozen fixture (`wx`); it must not run during build, startup, deployment or normal checks.

```sh
node --test scripts/i18n-visual.test.mjs scripts/i18n-translations.test.mjs
npx vitest run --config vitest.admin.config.ts tests/admin/i18n-seo-invariants.test.tsx
node --test backend/test/seo-locale-baseline.test.mjs
node scripts/i18n-visual.mjs capture --approved-pr3 true --base-url URL --out DIR --source-root CLEAN_SOURCE --fixture-manifest FILE --font-manifest FILE
node scripts/i18n-visual.mjs compare --approved-pr3 true --pr3-publication withheld --baseline MAIN_A --candidate CANDIDATE --baseline-errors MAIN_B --out RESULT
npm run check
```

For the final publication gate use `published`; never discover the expected links or enabled pixels from the candidate. Later copy/display/publication work is not part of Task 1.

## Review hardening and capture timing

`publication.mjs` independently declares the eight eligible HTTP/visual paths,
five ready static paths and thirteen excluded HTTP controls. The HTTP gate
checks complete path coverage and both withheld/current and test-published
configurations through both GET/HEAD transports; it does not infer eligibility
from returned links. Blog classification uses URL pathname, including query/hash
variants. Production publication remains unchanged.

`compareCaptures` accepts an independent `pr3Baseline` argument for synthetic
fixtures through the same comparison path. It retains the fixed merged-main
SHA/environment/case/byte/geometry/PNG guards. The CLI never accepts this argument
and always loads the frozen pin. Run `node --test scripts/i18n-visual.test.mjs
scripts/i18n-translations.test.mjs` for original/enabled positive controls and
end-to-end rejection mutations, including every metadata surface and both link
serializers. The admin invariant suite also exercises React DOM's actual client
link serialization.

Captures now record `pauseMarginMs`: 1000 in PR3, 100 in legacy/default mode.
Comparison asserts equal margins and requires an explicit 1000ms PR3 baseline.
Old unannotated PR3 manifests must be recaptured; the frozen digest fixture is
unchanged. Legacy unannotated default captures retain their implicit 100ms.
The larger initial margin means timers due within that first second can fire
before the shot; a candidate-only transient that ends during this interval is
not covered by the identity gate. It is not a pixel mask or timer exemption.

On desktop home, PR3 opens/closes the language menu after the initial frame,
before carousel/menu/search states. Those later states intentionally include
that pointer-interaction history and are not the PR2 capture flow.

Task 11 must implement the literal frozen selector markup: `type` first on the
button, retained `role="option"`/attributes and `text-muted-foreground`, with no
extra hover/focus/cursor classes or accessibility attributes unless separately
approved and re-pinned. Requests are archived, not compared: Task 11 must
separately assert that cold VI visits never eagerly fetch the EN dictionary.

The generator rebuilds the pinned source's ignored backend dist before importing
it; a clean Git status alone is not build provenance. It still refuses to
overwrite the existing frozen fixture. Prettier ignores that fixture explicitly.
