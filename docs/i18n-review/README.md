# Minh's VI | EN copy review

- [Markdown table](translations.md)
- [UTF-8 CSV for a spreadsheet](translations.csv)
- [Provenance, row counts and SHA-256 digests](receipt.json)

**Pending Minh review. No approval is implied.** These are seed/source exports, not a live database inventory. They do not enable English publication or switching, propose backfill, or write to a database.

## Scope and reconciliation

The 969 rows comprise:

| Source                                                                               | Rows |
| ------------------------------------------------------------------------------------ | ---: |
| Every dictionary key, including Home/About/Contact, plural forms and SEO             |  253 |
| 74 products × 8 stored EN fields                                                     |  592 |
| 6 types × name/plural/tagline                                                        |   18 |
| 7 collections × name/tagline/intro                                                   |   21 |
| Catalogue attribute labels, option labels/notes, collection themes and quote         |   31 |
| Every site-config string: translated public copy, shared literals and legal identity |   54 |

Vietnamese food themes remain unchanged proper names. Blog seed records have no EN fields and are not included as invented translation gaps. New English seed fields and untranslated site-config strings are discovered rather than silently skipped; count changes require reconciliation in the test and this guide. Public description, image alts and place name have site-owned English values. Company legal name and registered address appear only on Vietnamese admin sales documents and are explicitly marked intentionally VI-only, not silently omitted or given an invented legal translation. URLs, identifiers, channel names and brand names are shared literals.

VI and EN cells contain **raw stored values**, never display fallbacks. Status distinguishes unreviewed translations, identical/shared text, missing EN, English-only text and factual unknowns. The 148 empty material/format fields are factual unknowns, not translation tasks. The 148 optional empty SEO overrides are labeled with their EN derivation source; the actual source text appears in its own field row. Runtime SEO formatting and eligibility remain application responsibilities.

Markdown escapes pipes/markup and represents embedded newlines with `<br>`. CSV uses LF row separators, preserves quoted newlines, double quotes and placeholders, and includes a UTF-8 BOM for Vietnamese text. A leading apostrophe neutralizes formula-like spreadsheet cells; remove it only after checking the value if reusing CSV as data. This is a **review export, not an import format**.

## Generate and check

Run from the repository root:

```sh
node scripts/i18n-translation-table.mjs --out-dir docs/i18n-review
node scripts/i18n-translation-table.mjs --check
node --test scripts/i18n-translation-table.test.mjs
```

The writer requires an explicit destination and writes only `translations.md`, `translations.csv` and `receipt.json` there. `--check` is read-only. Configs are parsed as literal TypeScript, never executed. The two generated seed copies must agree with each other and their TS/asset sources; regenerate stale seeds separately first.

The source base SHA is HEAD **when generated**. Per-file hashes bind the exact working-tree inputs, including any uncommitted copy edits and the exporter itself. The sync test reuses that base SHA while recomputing all source/output hashes, avoiding a self-referential commit hash when the artifacts themselves are committed. No timestamps or network calls affect output.

After editorial changes, regenerate both formats and retain any actual Minh approval against the final output digests. Generating the table does not record approval. Use a separate explicit `--out-dir` to create an external handoff bundle, or copy these three files together unchanged.
