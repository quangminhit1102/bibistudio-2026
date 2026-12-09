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

Identity migration **006_hero_permissions.sql** adds the six permission rows and
copies legacy role grants: view → view, create → create, update → update + design
+ publish, delete → delete. It uses additive, idempotent inserts. Full-access
roles and existing grants are not modified. The identity migration runner now
supports reusable transactional `INSERT IGNORE` data steps: the step and its
ledger entry commit together, and dirty recovery verifies the recorded SQL hash.

This release requires identity schema **6**. Run the normal documented database
migration/bootstrap procedure before activation; this is not a migration-free
deploy. Release metadata automatically derives the minimum from packaged assets.
Older releases declaring maximum schema 5 cannot be activated against schema 6
through the guarded rollback path. No host configuration changes are included.

`homepage.*` remains registered and stored for compatibility; no current Hero or
media permission checks use it. Existing `homepage.*` **audit event names** and
HTTP paths remain unchanged: these are not capability checks.

The blank-site fixture still enables `content`, which owns `hero`; no extra site
module, translated public text, or site-specific data is required. The same core
permission and gating tests run against the blank site.
