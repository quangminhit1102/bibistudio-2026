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
