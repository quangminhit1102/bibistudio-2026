# Bilingual content: isolated rollback compatibility

Task 10 rechecked the actual preserved Task 1 baseline backend from
`bd45a06664f15ce07cabb1e5e39777568e547371` against migration 006 and the current
host lifecycle tools (worktree based on `871a145ff2e59222ae708aade16b0fd2335ff0a1`).
This is not a synthetic future-version assertion and not a production rollback.

The retained harness creates a fresh isolated test database, migrates it through
006, seeds with the old binary, and invokes that binary's real status CLI using
an isolated private env. It checks old public/admin reads, authored EN and ledger
preservation, and current `prepareContent` rollback preparation with the old
five-file manifest. No rollback DDL is run; invoking the old migrator against the
new schema is separately required to reject. The backup receipt in this harness
is a fixture, not proof of a real paired backup.

```sh
node --test /home/ubuntu/repos/i18n-content/task-1/old-backend.test.mjs
```

Result retained in `/home/ubuntu/repos/i18n-content/task-10/old-backend.log`:

```text
OLD_HOST_ROLLBACK_OK current prepareContent + actual old CLI; no migrate; validated old five-file assets; idempotent seed
OLD_BINARY_COMPAT_OK bd45a06; status capability 8/five checksums; public 10 posts/74 products; authenticated admin reads; seed no-op; old DDL rejected; ledger/EN unchanged
ℹ tests 1
ℹ pass 1
ℹ fail 0
OLD_BINARY_EXIT=0
```

The original raw logs remain local handoff artifacts. A portable harness is now
committed at `backend/test/rollback-old-binary.test.mjs`.

## Portable reproduction

Start with the normal local dependencies and isolated test-MySQL prerequisites
from the operating guide. No production env or database is used. From the current
repository root, choose a new absolute path outside the checkout for `OLD`:

```sh
git rev-parse --is-shallow-repository
# If true, first run: git fetch --unshallow
OLD=/absolute/persistent/path/bd45a06-rollback
git worktree add --detach "$OLD" bd45a06664f15ce07cabb1e5e39777568e547371
npm ci --prefix "$OLD/backend"
npm run build --prefix "$OLD/backend"
npm run build --prefix backend
BIBI_ROLLBACK_BACKEND="$OLD/backend" node --test backend/test/rollback-old-binary.test.mjs
```

The harness checks the old source/lockfile against the pinned git object, creates
a disposable DB, runs the old CLI and current host preparation, and removes its
private fixture env. Without `BIBI_ROLLBACK_BACKEND` it is explicitly skipped in
the default suite; the dedicated command must pass for actual rollback evidence.
Its backup receipt is still a test fixture, not proof of a real paired backup.

Before production approval, Minh must still verify the paired DB/private-asset
backup and real rollback release, install hash-verified host tools from the actual
reviewed merge SHA with all six migrations, retain complete capability-8 status
with six matching checksums, review preview/fill counts, and acknowledge the final
wording hashes. See [operating instructions](../../build-and-deploy.md#6-truy-cập-và-bootstrap).
No production bootstrap, preview, migration, fill, activation or rollback was run.
