# Vietnamese output baseline

Use a clean committed source worktree, its packaged release, and a loopback-only isolated SEO server (see `tests/e2e/helpers/seo-server.mjs`). Seed the isolated DB from that release's `backend/content-seed.json`, use its frontend/media and SEO snapshot, and set the fixture clock to `2026-11-29T12:00:00.000Z`. Never point the fixture at production. The generated identity hashes the seed input, not arbitrary live database contents; an edited database is not the same fixture.

Generate provenance before capture; no hand-written manifest is needed:

```sh
node scripts/i18n-visual.mjs fixture --artifact /absolute/packaged-release --source-root /absolute/clean-source --out /persistent/fixture.json
node scripts/i18n-visual.mjs capture --base-url http://127.0.0.1:PORT --out /persistent/baseline --source-root /absolute/clean-source --fixture-manifest /persistent/fixture.json
node scripts/i18n-visual.mjs compare --baseline /persistent/baseline --candidate /persistent/candidate --out /persistent/comparison --replacements /persistent/identities.json --baseline-errors /persistent/independent-main
```

`--source-root` defaults to the current directory. Artifact source SHA must match its clean source root. `fixture` derives seed/media hashes and the source SHA from the packaged artifact and writes the requested file. Keep it with the raw capture. Only the exact legacy home transition-error pair may use `--baseline-errors`; that capture must be independent and pinned to the baseline's SHA and environment.

Media identity preserves the original baseline's sorted `(relativePath, sha256)` entries for `avif|webp|jpg|png|svg|woff|woff2` files. Do not change this extension selection for a candidate alone; expanding it requires a new baseline/control pair.

Bundled head assets must start at `/assets/`, not another origin or a nested prefix. Full tag text (including inline script content and every attribute) is compared after replacing only the eight-character Vite filename hash with `BUILDHASH`. New asset tags are retained in the manifest. A missing or changed old tag fails unless its exact normalized tag is explicitly listed in a JSON array supplied with `--asset-removals FILE`; retain that declaration with the evidence. Never declare a stylesheet removal merely to hide changed attributes.

The replacement JSON maps explicit asset filenames/paths or hex release identifiers, never words, markup, routes or whitespace. Replacements are simultaneous and retained in comparison evidence. They apply to response and head transport identities, never rendered DOM.

Bundled `/assets/*.js` module scripts and modulepreload links, and `/assets/*.css` stylesheet links, are declared transport nodes: adding i18next chunks is allowed. `head-assets.json` and `comparison.json` retain normalized old/new tags plus additions/removals separately. All other head nodes are compared exactly as an order-insensitive collection, including their internal text/attributes. Formatting-only whitespace between head nodes is excluded; title/description/JSON-LD, external font stylesheets, preloads, canonicals and rendered DOM are not exempt. Response bodies remain literal. Client heads are compared when captured.

Captures retain original bytes, screenshots and errors. A self-comparison is a harness sanity check, not cross-render determinism or feature parity. Finite CSS effects settle naturally; infinite motion and application timers are not disabled.
