# Minh's VI | EN copy review

- [Markdown table](translations.md)
- [UTF-8 CSV for a spreadsheet](translations.csv)
- [Provenance, row counts and SHA-256 digests](receipt.json)

**Informational — not a merge gate.** Minh delegated merge authority on **2026-12-03 21:32**: “tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi”. This does not assert copy review or production approval; ask Minh before deploying. This export combines interface sources with the proposed site-owned English fill, paired with captured live Vietnamese content. It does not write to a database, fill content, or enable blog publication. Existing eligible catalogue publication and the switcher are unchanged.

## Scope and reconciliation

The 1,029 rows comprise:

| Source                                                                               | Rows |
| ------------------------------------------------------------------------------------ | ---: |
| Every dictionary key, including Home/About/Contact, plural forms and SEO             |  254 |
| 74 products × 8 proposed raw EN fields against captured live VI                      |  592 |
| 11 live posts × title, excerpt, complete rich body and two optional SEO overrides    |   55 |
| 3 live content-category names                                                        |    3 |
| 6 types × name/plural/tagline                                                        |   18 |
| 7 collections × name/tagline/intro                                                   |   21 |
| Catalogue attribute labels, option labels/notes, collection themes and quote         |   31 |
| Every site-config string: translated public copy, shared literals and legal identity |   55 |

The content source is `site/content-translations.en.json`; its matching `site/content-translations.sources.json` retains all reviewed VI inputs, read-only observation endpoints, source digests and the reviewed seed digest. The backend JSON is a generated copy, not a second editorial source. Product rows replace duplicate seed rows in this table only; both frozen seeds remain unchanged. The other interface/type/collection sources retain their existing scope. Vietnamese food themes and names such as Đà Lạt stay intact. Company legal name and registered address remain intentionally VI-only legal-document identity; URLs, identifiers and brand names are shared literals.

All 11 live posts are included, including `thiep-hoa-giay-xoan-moi-tam-thiep-la-mot-cau-chuyen-duoc-lam-bang-tay`, which is absent from the frozen seed. US-English bodies retain the sanitized VI hierarchy, formatting, media references and safe links. Rich bodies are exported as raw `html-v1` JSON, escaped rather than rendered. The September article's live title promises five ideas but its body has only two numbered ideas; the translation preserves that source discrepancy instead of inventing sections. The two pen-care articles retain their different source cleaning intervals. These are editorial points for Minh, not silent corrections to VI.

For `do-what-you-love-notebook`, the live name is `Do What You Love What You Do` (without the seed's comma). Its name, full description and identical VI summary were freshly translated from the captured live values. Other ancillary EN fields retain reviewed seed values; the other 73 products retain all eight reviewed EN fields. Existing English wording is not permission to overwrite a future database value. Minh must approve the final output digests before merge.

VI and EN cells contain **raw values**, never display fallbacks. Status distinguishes unreviewed translations, identical/shared text, missing EN, English-only text and factual unknowns. The 148 empty material/format fields are factual unknowns, not translation tasks. The 168 optional empty SEO overrides (148 product, 20 post) stay empty and are labeled with their EN derivation source. Runtime SEO formatting and eligibility remain application responsibilities. The export itself never publishes content; runtime now supports readiness-gated EN blog heads, sitemap and first-visit detection. Unready posts remain VI fallbacks with no EN discovery.

Markdown escapes pipes/markup and represents embedded newlines with `<br>`. CSV uses LF row separators, preserves quoted newlines, double quotes and placeholders, and includes a UTF-8 BOM for Vietnamese text. A leading apostrophe neutralizes formula-like spreadsheet cells; remove it only after checking the value if reusing CSV as data. This is a **review export, not an import format**.

## Generate and check

Run from the repository root:

```sh
node scripts/generate-content-translations.mjs
node scripts/i18n-translation-table.mjs --out-dir docs/i18n-review
node scripts/i18n-translation-table.mjs --check
node --test scripts/i18n-translation-table.test.mjs
```

The writer requires an explicit destination and writes only `translations.md`, `translations.csv` and `receipt.json` there. `--check` is read-only. Configs are parsed as literal TypeScript, never executed. The two generated seed copies must agree with each other and their TS/asset sources; regenerate stale seeds separately first.

The translation generator reads only the selected site's optional English file (`SITE_DIR`, default `site`), validates it, and writes deterministic `backend/content-translations.en.json`. A site without a payload generates empty arrays, never BiBi data. Malformed inputs fail without replacing the previous output. Source drift requires recapture, retranslation and review—not changing a checksum to bypass review. The receipt binds both site files, the generated asset, validator and generator as well as the prior inputs. Snapshot null/missing strings normalize to `''`; source hashes use UTF-8 `JSON.stringify([kind, ...orderedFields])` with the field order specified in the approved plan.

The source base SHA is HEAD **when generated**. Per-file hashes bind the exact working-tree inputs, including any uncommitted copy edits and the exporter itself. The sync test reuses that base SHA while recomputing all source/output hashes, avoiding a self-referential commit hash when the artifacts themselves are committed. No timestamps or network calls affect output.

After editorial changes, regenerate both formats. The receipt records the delegated merge authority, not a claim that individual rows were copy-reviewed; row statuses remain informational. Retain any subsequent copy review against the final output digests. Use a separate explicit `--out-dir` to create an external handoff bundle, or copy these three files together unchanged.

## Rollback compatibility evidence

Task 1 exercised the actual `bd45a06664f15ce07cabb1e5e39777568e547371`
binary, not a synthetic future-version test, on an isolated post-006 database.
Task 10 reran the retained harness against the current migration/lifecycle tools;
see the [committed compatibility evidence](../superpowers/reports/2026-12-03-i18n-content-rollback.md).
This is isolated local evidence, not a production acceptance.

```text
OLD_HOST_ROLLBACK_OK current prepareContent + actual old CLI; no migrate; validated old five-file assets; idempotent seed
OLD_BINARY_COMPAT_OK bd45a06; status capability 8/five checksums; public 10 posts/74 products; authenticated admin reads; seed no-op; old DDL rejected; ledger/EN unchanged
```

Retain this evidence with the release handoff. Production approval still requires
Minh's explicit deployment confirmation, reviewed preview/match counts, verified
paired DB/private-asset backup, bootstrap from the actual reviewed merge SHA with
all six migration checksums and a complete capability-8 status. No production
bootstrap, preview, migration, fill, activation or rollback was performed here.
See [build and deploy](../build-and-deploy.md#6-truy-cập-và-bootstrap) for the
owner-run procedure and the distinction between pre-merge canary and production.
