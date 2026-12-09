# Hero Slider permissions

Hero belongs to the existing `content` admin module and uses its own `hero`
resource. Public homepage rendering is unchanged. A disabled content module
refuses Hero permissions even for full-access users.

| Operation | Permissions (in addition to `hero.view`) |
| --- | --- |
| List, get, local preview, default-import status | None |
| Create draft, duplicate (always inactive and unscheduled) | `hero.create` |
| Create with active state or schedule | `hero.create`, `hero.publish` |
| Content, order, archive, restore | `hero.update` |
| Block layout/settings/position | `hero.design` |
| Active state, publish/expiry schedule, block enabled | `hero.publish` |
| Import site defaults (including their layout) | `hero.create`, `hero.publish` |
| Delete | `hero.delete` |

Mixed updates require every changed category. Unchanged publication fields in
the editor's full payload do not require publish. Date comparisons use instants,
not timestamp spelling. Content-only users retain the original publication
values on submit. Publish-only users can change publication without changing
content. All service checks use the freshly locked transactional principal, not
cached token permissions; bulk mutations recheck each item.

Media list/upload now accept `hero.view` / `hero.create` or `hero.update` where
they previously accepted the corresponding homepage permissions. Other media
consumers retain their existing permissions.

## Migration and deployment

Identity schema remains **5**, with its five SQL files and checksums unchanged.
Hero grants are module data, not a new identity DDL/security boundary. The normal
content-seed lifecycle performs a one-shot transactional backfill after content
migration 007 is complete: view → view, create → create, update → update + design
+ publish, delete → delete. Full-access roles and existing grants are preserved.

The backfill locks the content-007 ledger row, copies grants, and records
`_heroPermissionsBackfill: { schema: 1 }` in its existing JSON metadata in the same
transaction. Subsequent seeds skip it, including after an administrator revokes
Hero grants. Malformed markers fail closed; failed seeds roll back both grants
and marker. DDL fingerprints and migration checksums are preserved. This follows
the existing `_englishBackfill` seed precedent, not a new schema migration.
Each role receiving new grants is locked and its revision incremented once in
that transaction, so a pre-upgrade role editor gets a revision conflict rather
than overwriting the migrated grants. Replays do not bump role revisions.

Deploy directly through the existing production workflow: verified paired backup
→ identity migrate/seed/status (still 5) → content status/migrate if needed/seed
→ activate and probe. The current main release remains the schema-5 rollback
target throughout. No bridge, schema-range override, host bootstrap, or manual SQL
is needed on the already-content-007-capable host. Rollback keeps additive Hero
rows and the marker; rolling forward does not restore intentionally revoked grants.

`homepage.*` remains registered and stored for compatibility; no current Hero or
media permission checks use it. Existing `homepage.*` **audit event names** and
HTTP paths remain unchanged: these are not capability checks.

The blank-site fixture still enables `content`, which owns `hero`; no extra site
module, translated public text, or site-specific data is required. The same core
permission and gating tests run against the blank site.
