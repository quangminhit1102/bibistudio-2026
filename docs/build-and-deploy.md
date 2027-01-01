# BiBi Studio — develop, build, deploy và rollback

## SEO routing: local implementation; live acceptance BLOCKED

Task 7 authorizes **no production requests, SSH, cPanel action, deployment,
workflow dispatch or live-host changes**. Apache tests do not prove LiteSpeed's
dispatch into the existing `/api` Passenger mount. Minh must run the isolated
canary procedure below before production approval. If dispatch fails, **STOP**
and request the PHP fragment-gateway architecture decision, not a silent fallback.

### Versioned compatibility and bootstrap

The build adds `frontend/seo-capabilities.json` with exactly
`{version:1,releaseId,sourceSha,renderer:"/api/seo/render"}`. Shared
`ops/seo-routing.cjs` validates identities, compiled renderer/routes/model, shell
and SEO snapshot at build/inspection/startup. Malformed capabilities abort before
activation/runtime creation. Absence deliberately means legacy SPA, including
pre-capability releases that contain experimental SEO files. No manifest bump or
migration. Root rewrites are enabled only by validated capabilities, not a marker.
Rollback regenerates the correct SEO or legacy rules from its selected release.
The release `.htaccess` alone never enables SEO dispatch.

Passenger resolves `current` once and pins that release's shell/site, preserving
the existing runtime pool/options. SEO responses identify their release with
`X-Bibi-SEO-Release`. Only when the environment's config.json declares
`environment:"staging"`, Passenger adds `X-Bibi-SEO-Shell`, `X-Bibi-SEO-Site`
(exact-byte SHA256), `X-Bibi-SEO-Started` on `/api/seo/*` requests.
Staging renderer responses also add `X-Bibi-SEO-Target-SHA256`: the SHA256 of the
exact once-decoded outer `path` value received at Passenger dispatch, before the
same request enters Express/the renderer. The proof requires this hash on the
encoded missing target's GET and HEAD along with a rendered 404 SSR shell. These
diagnostic headers are absent in production and when config.json is missing.
Root routing uses the validated snapshot's fixed HTTPS origin, never request Host
as destination. Raw escaped public path/query survive 301 redirects. Public
`/sitemap.xml` and `/sitemap-N.xml` rewrite to backend `/api/seo` XML endpoints
before static fallback; other public GET/HEAD targets go to `/api/seo/render`.
API/admin/api-test/node-test/ACME/assets/`_bibi` retain their boundaries.

**LiteSpeed original URI:** lsnode can dispatch an internal SEO rewrite into
Passenger while preserving the original public URL, rather than forwarding
Apache's rewritten `/api/seo/render?path=...`. With SEO options enabled, the
backend therefore accepts raw public GET/HEAD URLs through the same renderer,
including the original query string; public sitemap URLs retain their XML
handlers. API paths remain API-only; admin/api-test/node-test/ACME/assets/`_bibi`
bypass the public handler as well. Other public methods return 405, and legacy
releases have no public handler. Both transports return
`X-Bibi-SEO-Release`. The direct API readiness probe and subsequent root health
check need no tool changes; production acceptance must still verify LiteSpeed.

### Locale-aware runtime sitemap (PR 2 infrastructure, PR 3 publication)

PR 3 enables `seo.indexableLocales: ["vi", "en"]` for BiBi through the existing
publication gate. This is source configuration, not a hosting activation or
translation-approval receipt. PR 2 provided the infrastructure. Readiness still
requires raw EN SEO title/description for static pages and raw EN name/long
description for products. EN-ready blog posts require meaningful raw EN title/body;
their EN URLs have self-canonicals, Article `inLanguage: "en"`, and reciprocal
VI/EN/x-default head and sitemap alternates. `/en/blog` is eligible once any live,
published post is EN-ready. Unready EN article mirrors retain VI content/canonical,
noindex and no EN discovery; EN lists label them "In Vietnamese" and use EN category
chrome when available. Document language follows the route, with explicit VI language
only on fallback content. Ready EN heads use `en_US`; VI and fallback blog
heads use `vi_VN`. The host-tool migration allowlist must include all seven files
through `007_homepage_hero.sql`. Organization/Product/BreadcrumbList nodes do not gain
`inLanguage`; Organization identity stays identical across locales.

The explicit manual acceptance gate is `node scripts/check.mjs e2e i18n`.
It checks the actual published configuration and a separate explicitly withheld
test artifact, edits/reads a real isolated EN product, compares
both GET/HEAD render transports, no-JS and hydrated heads with sitemap output,
and checks a one-locale blank artifact. Its fixture artifacts/receipt live in
ignored `.releases/i18n-*` paths. It is not added to CI or the default suite
registry. `npm run check`, blank-site, the frozen VI HTTP/header identity gate
and `docs/i18n-visual.md` remain separate acceptance requirements. Keep final
screenshots, raw captures, comparison and source/artifact/migration/config
hashes outside git. Local acceptance does not close the hosted owner receipt,
migrate production, approve translations or activate hosting. The explicit
switcher and BiBi's client-only first-visit detection are enabled in source.

The same manual suite seeds live-only complete/partial/empty/whitespace records,
Unicode slugs and a legacy type/product collision in a fresh isolated database.
It compares visible field fallback separately from raw SEO readiness, concurrent
cold responses, client history/races and unavailable/missing content. The blank
artifact is exercised with an English browser and webdriver disabled: no English
dictionary/module/request, option, discovery, detection or saved preference.
No optional collection prose or default-brand content is required by core tests.

The runtime sitemap uses the same `indexableLocales` publication gate and raw
availability policy as page heads. The blank site remains single-locale.
Enabling EN publication alone does not qualify untranslated pages:
static routes need raw EN SEO title/description; products need raw EN name and
long description (SEO overrides or short copy alone do not qualify). Type SEO
uses raw EN plural/tagline; collections use EN name/intro. Draft products,
inactive taxonomies and future/unpublished posts remain excluded. Blog URLs
never have EN sitemap entries or language alternates.

Qualified published pairs include reciprocal VI/EN and `x-default=VI` XHTML
links, with the same source `lastmod`. The XHTML namespace is present only in
shards containing alternates. Enumeration retains 500-row keyset reads, type
slug priority, deduplication, 50,000 URL / 50 MiB uncompressed shard limits
(including every alternate and namespace), and the existing singleflight,
60-second cache and 5-second failure backoff. Both original public sitemap URIs
and `/api/seo/sitemap*.xml` share the same generation. No deploy/robots rules or
production indexing have been activated by these local checks.

### Post-merge release-tool inventory (host/deployment gate OPEN)

Minh's owner-run receipt is pending. No local check/build authorizes production
activation. At candidate `a39000db65f91982f51aef2c0e2191c531689b56`, the
hash-pinned bundle must include every tracked file below, not just the new SEO
helper. Regenerate from the **actual reviewed merge SHA**; if that tree adds tools,
the generator's complete `git ls-tree` inventory takes precedence.

| Group                    | Files pinned from the merge commit                                                                                                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Receiver/release/routing | `ops/deploy.cjs`, `ops/receiver.cjs`, `ops/release.cjs`, `ops/seo-routing.cjs`, `ops/frontend.htaccess.template`, `ops/deploy-config.example.json`                                                                                                                            |
| Dependency lock          | `ops/package.json`, `ops/package-lock.json`                                                                                                                                                                                                                                   |
| Database/content/profile | `ops/database-lifecycle.cjs`, `ops/database-metadata.cjs`, `ops/content-lifecycle.cjs`, `ops/content-metadata.cjs`, `ops/profile-lifecycle.cjs`, `ops/profile-metadata.cjs`                                                                                                   |
| Visitor/context/control  | `ops/visitor-lifecycle.cjs`, `ops/visitor-metadata.cjs`, `ops/visitor-context-lifecycle.cjs`, `ops/visitor-context-metadata.cjs`, `ops/visitor-context-routing.cjs`, `ops/visitor-controls-lifecycle.cjs`, `ops/visitor-controls-metadata.cjs`, `ops/visitor-cron-policy.cjs` |
| Access logs              | `ops/access-log-cron.cjs`, `ops/access-log-metadata.cjs`                                                                                                                                                                                                                      |
| Passenger/PHP            | `ops/passenger/app.cjs`, `ops/php/loader.php`, `ops/php/relay.htaccess`                                                                                                                                                                                                       |
| Offline proof/generator  | `scripts/seo-host-proof.mjs`, `scripts/runtime.mjs`, `scripts/seo-bootstrap.mjs`                                                                                                                                                                                              |

The generator also emits `SOURCE_SHA`, `bootstrap.sh` and `SHA256SUMS`; compare
the independently delivered `checksumsSha256` and verify every entry. The ops
tree is copied into `TOOLS`; Passenger is additionally copied to
`ROOT/app/app.cjs` **last**. Proof scripts stay in the verified bundle. Neither
an application archive nor a successful CI build updates the stable host tools.
Retain the installer's backup and follow the restore procedure below on failure.
Do not invent the future merge SHA/checksums or substitute candidate hashes.

**Production bootstrap, after merge:** on the reviewed non-shallow checkout,
set `MERGE_SHA` to its real 40-character SHA. **Pre-merge canary only:** use the
reviewed PR head SHA as `BOOTSTRAP_SHA`, not GitHub's synthetic PR merge SHA;
this does not approve or authorize a production bootstrap. The generator accepts
either existing commit; its older "merge SHA" error wording is not an ancestry
check. For a pre-merge canary, set `PR_HEAD_SHA` from the reviewed PR head:

```sh
BOOTSTRAP_SHA="$PR_HEAD_SHA" # canary only, never production approval
```

For production after merge, use `BOOTSTRAP_SHA="$MERGE_SHA"` instead. In either
case, set `BUNDLE` to a new directory below an existing persistent parent:

```sh
node scripts/seo-bootstrap.mjs --sha "$BOOTSTRAP_SHA" --output "$BUNDLE"
(cd "$BUNDLE" && sha256sum -c SHA256SUMS)
```

No future merge SHA/checksum is invented here. This generator reads git objects
at that SHA, not the dirty worktree. It pins all tracked ops tools/templates and
proof/bootstrap/runtime scripts, emits `SOURCE_SHA`, `bootstrap.sh`, `SHA256SUMS`
and prints JSON including `checksumsSha256`. Send that expected digest through the
trusted review channel. Upload the offline bundle using cPanel File Manager; no
broad SSH or `curl | sh`. Application archives never update `bibi-deploy/tools`.

**Minh only, isolated canary first:** load Node24, pause concurrent canary jobs,
and use existing non-symlink directories mirroring production's layout:
`CANARY/tools`, `CANARY/environment/app`, `CANARY/environment/releases`.
The installer is an upgrade/bootstrap of an existing app: it unconditionally
backs up `ROOT/app/app.cjs`. On a fresh canary, Minh must first provision that
regular, non-symlink file from the verified bundle's `files/ops/passenger/app.cjs`
while Passenger is stopped. Do not start it before matching tools and a valid
`current` release/private configuration exist. An empty app directory fails.

```sh
ROOT="$CANARY/environment"
TOOLS="$CANARY/tools"
test "$(cat "$BUNDLE/SOURCE_SHA")" = "$BOOTSTRAP_SHA"
sha256sum "$BUNDLE/SHA256SUMS" # must equal checksumsSha256 from trusted generator JSON
(cd "$BUNDLE" && sha256sum -c SHA256SUMS)
sh "$BUNDLE/bootstrap.sh" "$TOOLS" "$ROOT/app"
npm ci --prefix "$TOOLS" --omit=dev --ignore-scripts --no-audit --no-fund
```

Pass: every checksum `OK`, `BOOTSTRAP_VERIFIED <exact BOOTSTRAP_SHA>`, and
`No activation, restart, pointer switch, migration or deployment performed.`
The installer validates hashes/syntax/target symlinks, backs up old files, and
copies Passenger last. Retain its backup path. This is not a transactional
multi-file upgrade: no concurrent receiver/job may run. Any failure means stop
and restore the backup under owner control. Future production bootstrap requires
separate Minh approval; it is neither authorized nor performed by this task.

**Bootstrap order is mandatory:** install the hash-matched stable tools (including
`seo-routing.cjs` and `deploy.cjs`) before replacing `app/app.cjs`; only then
restart Passenger. The new app imports `tools/seo-routing.cjs` even for legacy
releases, so new app + old tools can fail at boot. Pause concurrent receiver/jobs
throughout; application release archives do not update these stable files.
After each activation/rollback restart, deploy probes
`/api/seo/render?path=%2F` before enabling SEO routing. It requires HTTP200 HTML
**and** the pinned worker's `X-Bibi-SEO-Release` matching the selected release ID
(this identity header is available in production too; extended diagnostic
headers remain staging-only). Outgoing workers, non-200, non-HTML and failed or
timed-out requests retry within the same **60-second deadline** used for health
verification, with 250/500/1000ms backoff capped at 2000ms and each request capped
at 5s or the remaining budget, whichever is smaller. There is no five-attempt
cutoff. Each restarted activation/rollback target and each restored worker gets
its own shared routing-and-health window. Routing mismatches are retried within
that window, never rejected before its deadline. Exhaustion writes byte-identical legacy
routing for temporary SPA availability, but verification then rejects the
capability/routing mismatch and triggers the normal restore/rollback path; it
cannot report a successful SEO deployment in SPA mode. Complete the owner-
approved bootstrap before retrying. Verification compares the complete written
rules to those generated for the selected capability, in addition to root HTML,
version and static-image health. Fallback is not a passing host/SEO receipt.

**Minh-only bootstrap restore, in the isolated canary:** keep canary jobs paused;
set BACKUP to the exact printed backup directory (not a guessed timestamp), retain
the same verified BUNDLE/TOOLS/ROOT, and inspect those paths before copying. Restore
all previously existing tools and remove only files newly installed by this bundle;
restore Passenger last. These commands do not switch pointers, migrate or restart:

```sh
(
set -eu
test -d "$BACKUP/tools" && test -f "$BACKUP/app.cjs"
find "$BUNDLE/files/ops" -type f | while IFS= read -r file; do
  relative=${file#"$BUNDLE/files/ops/"}
  test ! -L "$TOOLS/$relative" || exit 1
  if test -f "$BACKUP/tools/$relative"; then
    cp -p "$BACKUP/tools/$relative" "$TOOLS/$relative"
  else
    rm -f "$TOOLS/$relative"
  fi
done
cp -p "$BACKUP/app.cjs" "$ROOT/app/app.cjs"
node --check "$ROOT/app/app.cjs"
npm ci --prefix "$TOOLS" --omit=dev --ignore-scripts --no-audit --no-fund
cmp "$BACKUP/app.cjs" "$ROOT/app/app.cjs"
)
```

Pass: commands exit 0; Passenger matches its backup and each backed-up tool matches
its restored file. If a parent path has become a symlink or any copy fails, stop
and inspect under owner control rather than resuming canary work. A restart is a
separate owner-authorized action after the complete restore, never part of copying.

### Minh's cPanel canary runbook (not run here)

**Outstanding owner prerequisites:** isolated TLS origin with HTTP/HTTPS/www
aliases, actual LiteSpeed/Passenger `/api`, a dedicated database/private paths,
no production credentials/docroot/tools/pointers/crons, staging noindex header,
and a harmless `/node-test` returning 200. `config.json` must use
`environment:"staging"`, the real canary `root`, isolated `site`, and `baseUrl`.
The current release also requires a private, owned mode0600, non-symlink
`ROOT/private/analytics-relay.json` before activation. Its exact keys are
`environment`, `origins`, `secret`, `targetUrl`. The relay validator currently
requires its internal `environment` to be `"production"` even on this canary;
the separate deployment `config.json.environment` must remain `"staging"`.
Use only canary origins/collect endpoint and a canary-only relay secret. Its
origins/secret must match `AUTH_ALLOWED_ORIGINS`/`ANALYTICS_RELAY_SECRET` in both
private env files; satisfy `GEOIP_COUNTRY_FILE` and `CLIENT_IP_SOURCE_VERIFIED`
checks in `ops/visitor-context-routing.cjs:validateRelayConfiguration` as well.

Provide two checksum-verified **real CI** artifacts A/B with capabilities and the
**canary origin baked into SEO snapshot/robots**. B's manifest `ciRunId` must be
greater than A's (activation rejects older runs; this proof also requires strict
inequality); release IDs must differ, although the runs may share source SHA.
Production-origin artifacts cannot be patched or relabelled. Extract via
the existing validated release process into `ROOT/releases/<releaseId>`, not
`current`. Both releases must be schema-compatible with only the canary DB.

**Download the pre-merge CI artifacts:** set the GitHub repository variable
`CANARY_ORIGIN` to `https://test.bibistudio.vn` (an exact HTTPS origin: no path,
query, credentials or trailing slash). On `pull_request` CI events only, the
opt-in `canary` job checks out the PR head SHA, generates a sibling site profile
with only its URL changed, builds with the real workflow run ID, and asserts
snapshot origin, robots Sitemap, manifest/frontend identity and SEO capabilities.
It uploads `canary-<PR-head-SHA>-<runId>` containing the `.tgz` and `.tgz.sha256`,
retained for 7 days. Download both A/B archives within that window and retain
the verified copies with the owner receipt if the proof needs longer.
An empty variable skips the job. No deploy, secrets or GitHub environment are used;
the existing production build/upload jobs are unchanged.

In GitHub **Actions → CI → the successful PR run → Artifacts**, download that
`canary-...` artifact, unzip locally, verify the `.tgz` SHA256 against the separate
checksum file, and transfer both through cPanel File Manager. Repeat for a
**second distinct PR CI run** with a larger run ID. Re-running jobs/an existing
workflow run only increments `run_attempt`, not `run_id`, so cannot provide B.
Use two normal PR updates that trigger fresh runs; finish downloading A before
triggering B (CI cancels superseded runs). Do not fabricate IDs, patch production
archives or use locally built verification artifacts as A/B. Keep both run URLs,
head SHAs and checksums with the owner receipt. These uploads do not deploy.

In cPanel Terminal set real approved `CANARY`, `BUNDLE`, `BOOTSTRAP_SHA`, `ORIGIN`,
`A`, `B`, and a new persistent private `RECEIPT` path. `ORIGIN` is the exact HTTPS
origin without a trailing slash. The proof script itself only reads local
canary files/probes HTTP/writes the receipt; it does not mutate hosting.
`--environment-root` may be omitted when the working directory is the canary
environment root; the two-option base-url/output interface is preserved.

```sh
ROOT="$CANARY/environment"
TOOLS="$CANARY/tools"
PROOF="$BUNDLE/files/scripts/seo-host-proof.mjs"
mkdir -p "$(dirname "$RECEIPT")"
test ! -e "$RECEIPT"
SITE=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).site' "$ROOT/config.json")
mkdir -p "$SITE/.well-known"
test ! -e "$SITE/.well-known/seo-host-proof.txt"
node -e 'require("node:fs").writeFileSync(process.argv[1],require("node:crypto").randomUUID(),{flag:"wx"})' "$SITE/.well-known/seo-host-proof.txt"
node -e 'const [tools,file,id]=process.argv.slice(1);require(tools+"/deploy.cjs").activateRelease(JSON.parse(require("node:fs").readFileSync(file,"utf8")),id).then(()=>console.log("CANARY_ACTIVATED "+id)).catch(e=>{console.error(e.message);process.exit(1)})' "$TOOLS" "$ROOT/config.json" "$A"
touch "$ROOT/app/tmp/restart.txt"
node "$PROOF" --base-url "$ORIGIN" --environment-root "$ROOT" --output "$RECEIPT"
```

Expect `SEO_HOST_PROOF_PENDING 1/4 (A, B, rollback A, cleanup A)`, exit **2**:
incomplete, not passing. Any `FAILED`/exit 1 means stop and inspect the receipt;
dispatch failure requires the architecture escalation above. Keep other clients
off the canary. The first GET pair after restart and next warm pair, durations
and worker start timestamps are recorded, not a latency/performance guarantee.
Repeat the activation command with final argument `"$B"`, touch restart, and run
the same proof command: expect `PENDING 2/4`, exit 2. Then rollback A without seeding:

```sh
node -e 'const [tools,file,id]=process.argv.slice(1);require(tools+"/deploy.cjs").rollbackRelease(JSON.parse(require("node:fs").readFileSync(file,"utf8")),id).then(()=>console.log("CANARY_ROLLED_BACK "+id)).catch(e=>{console.error(e.message);process.exit(1)})' "$TOOLS" "$ROOT/config.json" "$A"
touch "$ROOT/app/tmp/restart.txt"
node "$PROOF" --base-url "$ORIGIN" --environment-root "$ROOT" --output "$RECEIPT"
```

Expect `PENDING 3/4`, exit 2. Remove only the marker and measure cleanup:

```sh
rm "$SITE/.well-known/seo-host-proof.txt"
node "$PROOF" --base-url "$ORIGIN" --environment-root "$ROOT" --output "$RECEIPT"
node "$PROOF" --verify "$RECEIPT"
```

Both final commands must print `SEO_HOST_PROOF_PASS`, exit **0**. The verifier
requires raw observations, all receipt booleans true, exactly `["A","B","A"]`,
and this measured matrix (not operator checkboxes):

| Surface                                                             | Pass                                                                                                                                                             |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`, `/__seo-proof-missing`                                         | GET 200/404 twice each, SSR head, pinned release/shell/site headers, unchanged shell tail                                                                        |
| `/__seo-proof-missing/a%20b?x=a%26b`                                | GET twice and HEAD: 404 HTML, GET SSR/unchanged tail, HEAD empty; staging target SHA256 equals the exact escaped path plus query, not a decoded/truncated target |
| HEAD `/`, missing, `/sitemap.xml`                                   | 200/404/200, empty body, pinned headers                                                                                                                          |
| HTTP, HTTP-www, HTTPS-www `/__seo-proof/a%20b?x=a%26b&next=%252F+z` | 301, Location exactly configured HTTPS origin + identical escaped target/query                                                                                   |
| canonical HTTPS                                                     | actual 200/404 above, no loop                                                                                                                                    |
| `/api/version`, `/version.json`                                     | identities match pinned manifest/capability/realpath                                                                                                             |
| POST `/api/__seo-proof-missing`                                     | nonexistent endpoint, 404 application/json, not HTML                                                                                                             |
| `/sitemap.xml`, `/sitemap-1.xml`                                    | 200 XML urlset/index, not SPA, actual Passenger dispatch                                                                                                         |
| `/robots.txt`                                                       | exactly one Sitemap line naming configured public `/sitemap.xml`                                                                                                 |
| admin/api-test/node-test/`_bibi/index.html`                         | 200 without SSR; raw shell hash matches pinned file                                                                                                              |
| ACME marker                                                         | exact file hash before cleanup, filesystem missing AND HTTP 404 afterwards                                                                                       |
| A → B → A                                                           | each identity/hash matches its real release; A pointer/shell/site/root-rules hash and home HTML restored                                                         |
| A's hashed entry JS on B and rollback                               | same URL stays 200 with identical SHA256                                                                                                                         |

`cleanupVerified` measures marker removal plus restored A pointer/config, **not**
complete teardown. After saving the private receipt, Minh separately removes the
isolated canary/aliases/database and verifies absence in cPanel. No production
change belongs to this runbook. Before production approval, additionally check a
schema-compatible pre-capability release on the canary: absent capability means
ordinary SPA, unchanged API JSON, no missing renderer target; restore A afterwards.

Local command: `node --test scripts/seo-routing.test.mjs scripts/seo-host-proof.test.mjs scripts/auth-passenger.test.mjs scripts/content-release.test.mjs scripts/seo-bootstrap.test.mjs`.
Apache tests require Linux Docker, the pinned httpd image in their source and
OpenSSL; all listeners are loopback-only, with an ephemeral test certificate.
Renderer requests still share the runtime pool (2-second deadline, queue limit
20): no new HTML cache/rate limit or dedicated pool is claimed. Load/isolation
acceptance and actual LiteSpeed/cPanel proof remain owner gates.

## Chế độ hiện tại: chỉ production, tự phát hành khi CI main đạt

Luồng hoạt động: **push main → CI kiểm tra/build song song → Deploy production tự chạy với đúng artifact của lần CI đó → deploy → smoke test → tự phục hồi nếu lỗi**. Vẫn chạy tay được Deploy production và Rollback production bất cứ lúc nào (mục 3 và 4). PR và nhánh khác không bao giờ deploy.

Tạm dừng tự phát hành: đặt repository variable `AUTO_DEPLOY` = `false` (Settings → Secrets and variables → Actions → Variables), hoặc ghi `[skip deploy]` trong commit message của commit mới nhất trong lần push. Xóa biến hoặc đổi giá trị khác `false` để bật lại. Khi tạm dừng, CI vẫn tạo artifact và deploy tay vẫn dùng được.

**Relay IP/quốc gia đã phát hành 14/11:** release `032ec991fe11673b8a00298c0276fbcad59fa83b-43563390060`, production43566445860 và forward43568216450 Success; rollback43567948441 về v5 đã kiểm chứng. Hai nguồn Windows/hosting, hai hostname, HMAC/replay/privacy/auth và UI desktop/mobile đạt. Giữ trust=false; IP Chưa xác minh, quốc gia Ước lượng. Xem [biên bản và giới hạn](superpowers/reports/2026-11-14-visitor-relay-acceptance.md).

**Analytics13/11 đã phát hành production:** release `ee12307cf68f45484d59c3b77c2f6f7f83a07f47-43382604855`, [workflow43383614666](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/43383614666) Success. Có bộ lọc ngày1/6/12tháng/custom, chart theo phiên, chi tiết gọn và lịch sử không TTL. Manifest5 dùng visitor ledger1 riêng, auth schema vẫn4. Đã nâng receiver, native backup/restore, gỡ đúng importer/TTLcron và rollback thật về3beb58f rồi forward; giữ dữ liệu log cũ. Sửa CageFS bằng cách bỏ SSH_ORIGINAL_COMMAND chỉ khỏi child crontab, không khỏi receiver. **IP thật vẫn chưa đạt; trust=false, UI hiển thị Chưa xác định** theo phạm vi chủ website yêu cầu deploy. Xem [biên bản production](superpowers/reports/2026-11-13-visitor-analytics-production-release.md), [vận hành analytics](visitor-analytics-operations.md) và [yêu cầu Tino](visitor-ip-hosting-request.md).

Staging tạm ngừng theo yêu cầu người dùng. YAML được giữ tại `.github/workflows-disabled/staging.yml`; domain, files, credentials và lịch sử run được giữ để bật lại. Production không còn yêu cầu một deployment staging thành công. Đổi lại, release mới được thử trên hosting lần đầu ngay tại production; giữ gate duyệt, baseline/bản trước và rollback.

Trạng thái website hiện tại phải đọc từ [API version](https://bibistudio.vn/api/version) hoặc [API test](https://bibistudio.vn/api-test), đối chiếu với run GitHub. Không suy luận website đã cập nhật chỉ từ một build thành công.

**Profile đợt2 đã phát hành07/11:** release `da41998cafcce0feee301e168995874c590303bb-42356811515`, hồ sơ tự phục vụ/phone/avatar, feature schema1/manifest4, receiver và private assets đã cấu hình. CI/build, upload PNG/JPEG/gần2MiB, UI desktop/mobile và paired restore có ảnh đạt; đợt đầu gặp LiteSpeed406 đã rollback rồi phát hành bản JSON có giới hạn. Xem [biên bản production](superpowers/reports/2026-11-07-admin-profile-production-release.md) và [vận hành hồ sơ](admin-profile-operations.md). Local chạy lại `npm run db:setup:local` một lần khi nâng source; lệnh develop hằng ngày không đổi.

## 1. Ba lệnh local

**Relay IP/quốc gia đã kiểm chứng local/CI, chưa phát hành:** sau khi cập nhật source, bật Docker Desktop và chạy `npm run db:setup:local` một lần để chuẩn bị feature schema, khóa relay riêng và dữ liệu quốc gia đã khóa checksum. `npm run dev` tự chạy FE, Node và PHP; không cần cài PHP trên Windows hay chạy lệnh PHP riêng. Lần đầu cần tải Docker image PHP đã khóa digest. Ctrl+C dừng cả ba, inspector Node vẫn ở `127.0.0.1:9230`. Preview tự chạy relay nếu runtime có cấu hình tương ứng. IP loopback/private ở local được ghi là chưa xác định; các IP công khai trong bài test là fixture riêng. Khóa local không được dùng cho production. `npm run check` bao gồm kiểm tra PHP/MySQL và trình duyệt thật; `npm run build` vẫn là lệnh đóng gói.

**In phiếu giao hàng đã phát hành12/11:** release `3beb58fc9f2f2fc7125e91bdb6df85c179dbbccf-43259550001`, production43261003682 thành công. Editor bản in riêng lấy dữ liệu khách hàng/sản phẩm browser hiện có, VAT tính thêm, A4 và chữ ký theo mẫu đã duyệt; không ghi phiếu gốc hay đổi schema. Có boundary chỉ đọc để thay API sau này. CI/check/build, UI production và hộp thoại in Edge đã kiểm chứng; giữ release trước `da41998…-42356811515` làm rollback. Xem [biên bản phát hành](superpowers/reports/2026-11-12-delivery-slip-print-release.md).

**Usability06/11 đã phát hành cùng release07/11:** sửa màn edit phiếu bị chờ role local trong HTTP session, dirty guard sản phẩm/bài viết, tooltip sidebar thu gọn, trạng thái chỉ đọc và badge semantic. Đợt1 không đổi DB schema/RBAC; đã đưa source lên production cùng hồ sơ đợt2. Xem [biên bản đợt1](superpowers/reports/2026-11-06-admin-usability-wave1-acceptance.md); các biên bản production bên dưới vẫn chỉ áp dụng release cũ.

**Nhật ký cPanel đã deploy05/11:** release `d7a47285ddd54848b34c58ed6948b871d2b0ba99-42063626652`, workflow42065964107 thành công; API thật đọc được Log mới và9392record archive. Cùng trang Khách truy cập có Log mới (snapshot cache, mặc định), Lịch sử archive (giữ lâu dài) và Khách và sản phẩm hiện có. Feature schema2/manifest3 tách auth schema4, có backup/rollback giữ dữ liệu. Cron `*/15 * * * *` đã cài06/11; quan sát job tự chạy07:45VN thành công, Log mới575record. UI production đã kiểm tra Tải lại/chi tiết/chuyển nguồn/trang94 archive. Owner đã đồng ý kiểm chứng chu kỳ archive thật sau deploy; nguồn IP thực vẫn chưa được xác minh. Xem [vận hành nhật ký](access-log-operations.md) và [acceptance local/live](superpowers/reports/2026-11-05-cpanel-access-log-acceptance.md).

**Đợt auth đã phát hành05/11:** login/RBAC/account/audit/visitor dùng MariaDB cPanel, artifact `e7257b4962d1afd7689234c70cb65fb176e828d3-41852205705`. Deploy, native backup/restore-check và rollback/phát hành lại đã qua; xem [biên bản thực tế](superpowers/reports/2026-11-04-admin-auth-acceptance.md), [vận hành](admin-auth-operations.md) và [API/schema](admin-auth-api.md). Receiver/Passenger đã hỗ trợ schemaVersion2. Riêng IP khách thực chưa đạt: proxy hosting chỉ đưa loopback, không sanitize forwarded headers; giữ trust=false, cần cấu hình phía hosting trước khi chấp nhận số liệu IP.

Admin demo local nằm tại `/admin`, dùng cùng lệnh dev/check/build. Đợt nghiệp vụ 02/11 đã kiểm chứng local và phát hành production tại commit `4c6e070`: khách mua hàng, phiếu VAT có/không, báo cáo, visitors và popup thông báo. Xem [biên bản production](superpowers/reports/2026-11-02-admin-production-release.md). Xem [hướng dẫn admin](admin.md) và [biên bản kiểm chứng](admin-acceptance.md). Dữ liệu/ảnh admin lưu trong trình duyệt, chưa nối Express/MySQL và chưa làm thay đổi catalogue public.

Đợt hoàn thiện UI trước đây dùng fixture login trong trình duyệt. Runtime mới trên `codex/admin-dashboard` dùng HTTP AuthService; không dùng fixture đó để đăng nhập. Account local `admin`/`user01` lấy password bootstrap trong file ignored do setup tạo. Acceptance local không thay đổi các biên bản production cũ.

Dùng **Node24**; cài dependencies lần đầu hoặc sau đổi lockfile bằng `npm ci`. Hook cài cả backend và deploy tools theo lockfile riêng. Để develop auth, bật Docker Desktop rồi chạy một lần `npm run db:setup:local`. DB local được tách khỏi test DB và hosting; không cần secret hosting. Những lần dev sau không tự migrate/seed.

Đợt biên tập 03/11 dùng TinyMCE GPL tự host và chỉ kiểm chứng local, chưa phát hành. `npm ci`, `npm run dev` và các prebuild chuẩn bị asset editor bằng `scripts/prepare-tinymce.mjs`; không cần API key Tiny Cloud hoặc secret CI mới. Asset vendor có version, kèm bản dịch tiếng Việt và giấy phép, được sinh từ dependencies vào `public/vendor/tinymce-<version>/` (Git bỏ qua) rồi đưa vào artifact FE. Cách biên tập/lưu local và tương thích nội dung cũ xem [hướng dẫn admin](admin.md#biên-tập-bài-viết-và-sản-phẩm--local). Không lấy UI local làm bằng chứng đã có CMS backend hay đã deploy production.

| Việc                   | Lệnh            | Kết quả cần thấy                                    |
| ---------------------- | --------------- | --------------------------------------------------- |
| Develop/debug FE và BE | `npm run dev`   | FE/BE cùng READY, `/api-test` gọi API local         |
| Kiểm tra               | `npm run check` | TypeScript, lint theo phạm vi, ảnh và tests đều đạt |
| Build FE và BE         | `npm run build` | Artifact và checksum được tạo, exit 0               |

Xem bản build local: chạy `npm run build`, lấy đường dẫn bundle `.releases/local-<SHA>` từ kết quả, rồi chạy `node scripts/preview.mjs .releases/local-<SHA>`. Shortcut `npm run build -- --preview` hiện gặp vòng import sau khi tạo artifact (đã quan sát ngày 01/11/2026); dùng hai lệnh riêng đến khi tooling được sửa.

FE mặc định `http://localhost:5173`; `/api` proxy tới BE `127.0.0.1:3001`, quản trị ở `/admin`. Trang `/api-test` hiển thị version FE/BE và API cơ bản; `/api/ready` còn kiểm tra private config, schema và Master account. FE có HMR; BE tự restart khi sửa source. Inspector BE là `127.0.0.1:9230`; debugger có thể attach, pause/resume và debug TypeScript. Log có tiền tố FE/BE, báo UNAVAILABLE khi BE lỗi và READY sau khi phục hồi. Ctrl+C dừng cả hai; có thể khởi động lại mà không bị giữ cổng.

`.env.example` mô tả tên cấu hình; env thật bị gitignore. Setup sinh `.env.local` cho runtime và `.env.migration.local` cho thao tác DB có chủ đích. Không chép key/env production vào source hoặc VITE_*. API local mới có auth/account/role/permission/audit/customer-access; các module kinh doanh/content/media vẫn lưu local. Chỉ `/api/health` đạt chưa đủ chứng minh đăng nhập/MySQL sẵn sàng.

### Cấu hình site (`site/`)

Mọi thứ riêng của thương hiệu nằm trong `site/`: `site.config.ts` (tên, domain, liên hệ, SEO, font, module admin), `catalogue.config.ts` (thuộc tính sản phẩm, cách nhóm sản phẩm trong một bộ sưu tập, và phần riêng của trang từng bộ sưu tập trong `collectionPages`), `theme.css` (màu và font), `locales/*.json` (từ điển phẳng của giao diện công khai), `pages/` (thân trang chủ, giới thiệu, liên hệ) và `assets/` (logo, ảnh của ba trang đó). Phần lõi (`src/`) chỉ đọc qua `src/platform/site.ts` và `src/platform/pages/`; JSON mặc định định kiểu `MessageKey` và tài nguyên i18next, còn `messageKeys` trong `src/platform/site-contract.ts` quy định các khóa bắt buộc. `src/lib/messages.ts` chỉ giữ hàm thuần `fill` và kiểu `Values`/`Translate`, không có `t()` toàn cục. React dùng `useSiteTranslation()` trong provider của router; SEO nhận `SeoContext = { locale, translate }` làm tham số đầu tiên (lấy từ `seoContextFor(context)`), còn `toPublicPost(api, translate)` yêu cầu translator tường minh. Không truyền translator, cache hay instance i18next vào dữ liệu hydration; route chỉ trả về locale và đọc instance từ cache riêng của router. `scripts/site-boundary.test.mjs` chạy trong `npm run check` và báo lỗi khi tên thương hiệu, domain, số điện thoại hay email của site xuất hiện lại trong các thư mục lõi đã tách.

Tạo site mới và nhận bản sửa của lõi: [new-site.md](new-site.md). Test chỉ đúng với site này nằm trong `site/tests/`; `tests/fixtures/site-blank` là bộ site trống mà job CI `blank-site` dùng để chứng minh lõi không phụ thuộc site mặc định (bản build của nó ghi vào `.superpowers/site-blank`, không đụng `dist-cpanel`).

Build đọc site từ biến môi trường `SITE_DIR` (mặc định `site`), ví dụ `SITE_DIR=sites/khac npm run build:cpanel`. Thiếu `site.config.ts`, `catalogue.config.ts`, từ điển `locales/<locale>.json` của một locale đã cấu hình hoặc một trong ba file `pages/home.tsx`, `pages/about.tsx`, `pages/contact.tsx` thì build dừng và nêu đường dẫn bị thiếu; test/build từ chối từ điển thiếu/thừa khóa so với hợp đồng nền tảng và từ điển mặc định. Thêm khóa dùng chung phải cập nhật `messageKeys`, từ điển của mọi locale và site trống; EN rỗng dùng VI ngay khi biên dịch. `/en` chỉ áp dụng cho route công khai, tải riêng từ điển EN hiệu lực và tạm noindex; `/en/admin` trả 404, bộ chọn English vẫn tắt đến PR 3. Dữ liệu mẫu, ảnh sản phẩm và `src/data` chưa tách; tên kỹ thuật nội bộ có `bibi` (biến môi trường, cookie, header, khóa lưu trữ) giữ nguyên.

## 2. CI và artifact

[CI](../.github/workflows/ci.yml) chạy cho PR và push main/codex. PR không nhận deploy secrets. Chỉ successful main-push CI mới tạo artifact phát hành.

CI chia thành các job chạy song song, mỗi job một giai đoạn của `scripts/check.mjs`:

| Job          | Lệnh                                                                                     | Cần thêm               |
| ------------ | ---------------------------------------------------------------------------------------- | ---------------------- |
| `static`     | `node scripts/check.mjs static` (TypeScript, lint, ảnh catalogue)                        | không                  |
| `admin`      | `node scripts/check.mjs admin` (Vitest admin)                                            | không                  |
| `blank-site` | `node scripts/check.mjs blank-site` (kiểu, test admin và build cPanel với bộ site trống) | không                  |
| `backend`    | `node scripts/check.mjs backend` (test backend/scripts)                                  | MariaDB, PHP           |
| `e2e`        | `node scripts/check.mjs e2e <bộ>` — matrix 5 bộ trình duyệt                              | MariaDB, PHP, Chromium |
| `build`      | `npm run build`, `node scripts/visitor-context-bundle-check.mjs`, upload                 | MariaDB, PHP, Chromium |

`npm run check` không tham số vẫn chạy toàn bộ các giai đoạn theo thứ tự như trước; thêm tên giai đoạn để chạy riêng một phần khi debug local. Thêm bộ trình duyệt mới thì thêm vào `E2E_SUITES` trong `scripts/check.mjs` và matrix của job `e2e`; policy test sẽ báo nếu hai nơi lệch nhau. Một job lỗi làm cả CI run lỗi, nên artifact của run đó không được phát hành dù job `build` đã upload.

Artifact tên `release-<source SHA đầy đủ>-<CI run ID>`, chứa `<release ID>.tgz` và `.tgz.sha256`, giữ 30 ngày để duyệt/promote thủ công (không phải thời hạn mặc định của GitHub). Archive gồm frontend static, backend JavaScript đã biên dịch, backend package/lockfile và manifest; không chứa env thật, private key, node_modules, symlink hoặc source triển khai tùy ý. Local build mang tiền tố `local-` và không được dùng để phát hành.

Production xác minh CI run là push main thành công, đúng repository/workflow/SHA; chọn đúng artifact còn hạn theo tên/ID, tải chính artifact đó và so sánh SHA256 archive với sidecar của artifact CI. Không build lại trên đường phát hành. Khi staging tắt, không có checksum độc lập lấy từ staging; cả archive và sidecar phải đến từ artifact CI đã xác minh.

### Dung lượng Actions và chính sách giữ artifact

Repository private dùng GitHub Free có **0,5 GB dung lượng Actions trong gói**;
usage được tính trong kỳ thanh toán tháng, không phải mỗi tháng được upload thêm
0,5 GB mà không cần xóa dữ liệu cũ. Mọi `upload-artifact` trong ba workflow đang
hoạt động đều đặt `retention-days` rõ ràng, không dựa vào mặc định repository.

| Artifact | Khi upload | Thời hạn | Consumer/lý do |
| --- | --- | --- | --- |
| `browser-evidence-<suite>-<sha>-<runId>` | Chỉ khi job e2e lỗi (`failure()`) | 3 ngày | Ảnh chẩn đoán; không workflow/job downstream nào tải. Job thành công hoặc chỉ bị hủy không upload. |
| `browser-evidence-bundle-<sha>-<runId>` | Chỉ khi job build lỗi (`failure()`) | 3 ngày | Ảnh chẩn đoán bundle; không phải đầu vào deploy. Thiếu ảnh không làm upload lỗi. |
| `release-<sha>-<runId>` | Build đạt trên push `main` | 30 ngày, giữ nguyên | `production.yml` tải đúng artifact ID từ successful main CI sau kiểm tra nguồn. Cần giữ cửa sổ duyệt environment/promote tay hiện có, kể cả `AUTO_DEPLOY=false` hoặc `[skip deploy]`; không có hạn promote ngắn hơn đã được chấp thuận. PR/codex không upload release này. |
| `canary-<PR-head-sha>-<runId>` | Job canary đạt trên PR, chỉ khi `CANARY_ORIGIN` được cấu hình | 7 ngày (trước đây 30) | Minh tải thủ công hai archive A/B cho proof trước merge; vẫn cần upload khi thành công. Một tuần để tải/kiểm checksum; cần lâu hơn thì lưu bản đã xác minh ngoài Actions trước khi hết hạn. |

Giữ trigger upload release hiện có: tất cả PR checks vẫn build/kiểm tra tại chỗ,
không job nào cần tải release từ PR. Không chuyển release hoặc canary thành
`failure()`: chúng là gói dùng để phát hành/proof, không phải ảnh chẩn đoán.
Browser evidence trước thay đổi này trên `origin/main` đã giữ 7 ngày, không phải
90 ngày; cả hai upload nay chỉ giữ ảnh từ job lỗi trong 3 ngày.

`production.yml` không upload artifact. Nó tải archive ngay trong job promote,
sau khi environment cho chạy và `github-release.mjs` xác minh CI/artifact còn hạn;
cả auto-deploy và dispatch tay dùng cùng đường này. Duyệt/promote trước khi hết
30 ngày; artifact đã xóa/hết hạn bị từ chối, không tự build thay thế.
`rollback.yml` không upload/download artifact: `DEPLOY_ACTION=rollback` gọi SSH
rollback đến release thành công đã nằm trên host (hoặc baseline), rồi return
trước khi đọc `.release-download`. Vì vậy rollback không cần giữ thêm bản sao
Actions; retention không xóa release/receipt/backup trên hosting.

Chính sách mới chỉ áp dụng upload mới, **không xóa artifact đã tồn tại** và không
đảm bảo tự hết lỗi quota ngay. Khi dung lượng đã đầy, Minh cần rà/xóa artifact
chẩn đoán hoặc canary cũ không còn cần ở Actions (giữ lại release đang chờ duyệt),
hoặc tăng hạn mức; GitHub cần thời gian cập nhật usage sau khi xóa. Thay đổi này
không tự purge artifact, dispatch workflow hay deploy. Lưu evidence quan trọng
ngoài Actions trước ngày hết hạn; 0,5 GB vẫn có thể đầy nếu nhiều run lỗi hoặc
nhiều release lớn cùng còn hạn.

## 3. Deploy production

Workflow: [Deploy production](../.github/workflows/production.yml).

**Tự động:** khi CI của một push lên main đạt, workflow này tự chạy với release ID `<SHA>-<run ID>` của chính lần CI đó. Điều kiện: CI kết luận success, sự kiện push, nhánh main, cùng repository, `AUTO_DEPLOY` khác `false` và commit message không có `[skip deploy]`. Không cần thao tác gì; theo dõi ở Actions → Deploy production. Nếu khi run bắt đầu main đã có commit mới hơn (ví dụ chạy lại một CI run cũ), run tự bỏ qua deploy và ghi notice, để bản cũ không đè lên bản mới; muốn deploy bản đó thì chạy tay với release ID.

**Chạy tay** (deploy lại, deploy một bản cụ thể, hoặc khi đang tạm dừng tự phát hành):

1. Actions → Deploy production → Run workflow → chọn branch `main`.
2. Để trống release ID để deploy bản CI main đạt mới nhất; hoặc nhập release ID `<SHA>-<run ID>` (lấy từ tên artifact của CI run) để deploy đúng bản đó.

Cả hai đường đi qua cùng các bước:

1. Workflow kiểm tra nguồn CI/artifact, SSH check, upload và checksum, chuẩn bị release, cài dependencies production BE, chạy migration, đổi current, restart Passenger.
2. Chỉ báo deploy đạt sau HTTP/version/API404, browser ảnh sản phẩm, `/api-test` FE/BE khớp và kiểm tra assets/điều hướng của tab còn mở từ bản trước.
3. Sau deploy, mở website kiểm tra một sản phẩm và `/api-test`; đối chiếu release ID của API với run.

Environment `production` chỉ nhận main. Nếu environment còn required reviewer thì mọi run, kể cả run tự động, dừng ở Review deployments chờ Approve; muốn tự phát hành hoàn toàn phải gỡ reviewer trong Settings → Environments → production. Gỡ reviewer cũng bỏ bước duyệt của deploy tay và rollback.

Vì migration tự chạy khi deploy và rollback không down-migrate (mục 4), commit có migration phá vỡ tương thích nên dùng `[skip deploy]` hoặc `AUTO_DEPLOY=false`, rồi deploy tay khi sẵn sàng.

CI hoặc upload lỗi trước activation thì website không chuyển. Receiver kiểm tra hosting sau activation; nếu lỗi sẽ trả current/routing về bản trước và xác minh phục hồi. Nếu HTTP/browser/old-client smoke phía runner lỗi sau server activation, deploy client gọi rollback bản trước, kiểm tra phục hồi rồi báo job thất bại. Nếu rollback cũng lỗi, job báo rõ `ROLLBACK FAILED`; không coi đây là deploy thành công.

Sau khi cả HTTP/browser/old-client smoke đạt, deploy client ghi deployment record và trạng thái `success` lên GitHub. Nếu một trong hai lệnh API này lỗi (ví dụ GitHub HTTP 500), job chỉ in `::warning::` kèm lỗi và xác nhận release đã live, vẫn kết thúc thành công; không rollback website chỉ vì thiếu bản ghi GitHub. Đối chiếu release ID trên website/API và log smoke khi lịch sử deployment trên GitHub thiếu hoặc chưa có trạng thái `success`. Lỗi upload, deploy, smoke hoặc rollback vẫn làm job thất bại như trên.

## 4. Rollback production

Workflow: [Rollback production](../.github/workflows/rollback.yml). Chỉ có production, không cần chọn môi trường.

1. Actions → Rollback production → Run workflow trên main.
2. Nhập release ID đã thành công và còn trên hosting; hoặc `baseline` để về website static trước cutover.
3. Nếu environment còn required reviewer thì duyệt production. Hosting kiểm tra release, đổi con trỏ, phục hồi routing phù hợp, restart và xác minh HTTP.
4. Đối chiếu FE/BE, trang sản phẩm và ảnh. Baseline chưa có API demo nên kiểm tra static và checksum baseline. Có thể chọn lại release thành công vừa rời đi để phục hồi sau diễn tập.

Rollback không tắt tự phát hành: push main tiếp theo đạt CI sẽ deploy lại. Nếu rollback vì bản mới lỗi, đặt `AUTO_DEPLOY=false` trước, sửa xong rồi bật lại.

Deploy (tự động lẫn tay) và rollback dùng chung concurrency group `deploy-production`, không cancel run đang chạy; receiver còn khóa `flock` trên server. Baseline/bản thành công trước là điều kiện bắt buộc trước activation production. Giữ active, previous, baseline và năm release thành công gần nhất. Rollback không rewrite Git history và không rebuild. Database rollback chỉ đổi app tương thích schema; không down-migrate hoặc restore đè dữ liệu.

Không cố tình đưa fixture hỏng lên production. Mọi diễn tập rollback gây chuyển website thật phải thuộc phạm vi người dùng duyệt. Release pre-auth được duyệt riêng báo `degradedAdmin:true`; không dùng để khẳng định auth vẫn hoạt động. Xem biên bản auth05/11 ở trên.

### Điều kiện phát hành auth schema 5

Migration `005_login_security.sql` bổ sung trạng thái khóa đăng nhập và đổi mật khẩu bắt buộc. Receiver kiểm tra bản hiện tại trước khi chuẩn bị DB. Bản schema 4 và baseline pre-auth không đủ điều kiện phục hồi cho schema 5. Khi DB đã lên schema 5, receiver từ chối rollback về bản schema 4 hoặc baseline, kể cả baseline được cấu hình cho rollback suy giảm. Giữ nguyên DB khi rollback giữa hai bản schema 5 tương thích.

Giữ `AUTO_DEPLOY=false` hoặc dùng `[skip deploy]` cho lần publish trước khi duyệt phát hành. Trước khi approve, diễn tập một lần chuyển tiếp riêng trên hosting thử nghiệm với bản phục hồi đã xác minh enforcement khóa và đổi mật khẩu, bao gồm lỗi probe phía receiver và lỗi smoke phía runner. Luồng phát hành hiện tại không tự chuyển được từ bản schema 4 sang schema 5 vì thiếu bản phục hồi đáp ứng cả hai trạng thái. Bootstrap và kiểm tra checksum của receiver mới trước đợt chuyển tiếp đã được duyệt.

Trong lần diễn tập, chuẩn bị bản sao đầy đủ của `private/maintenance.env` cùng thư mục với file đang dùng, quyền `0600`, giữ nguyên cấu hình ngoại trừ `RELEASE_PROBE_PASSWORD`. Lưu file kế tiếp trước khi mở backend schema 5 cho người vận hành. Giữ tài khoản `bibi_release_probe` hoạt động và không cấp role. Chỉ chạy thao tác đổi mật khẩu trong cửa sổ bảo trì có phối hợp với deploy/rollback, trên backend schema 5 đang chạy tại origin HTTPS đã xác minh, trước khi probe tự động thực hiện login. Hiện receiver tự chạy probe ngay sau restart, nên lần chuyển tiếp cần bố trí backend và cửa sổ thao tác riêng.

Từ artifact chính xác, chạy `BIBI_MAINTENANCE_ENV_FILE=<maintenance.env tuyệt đối> node backend/dist/db/probe-cli.js <release-id> <source-sha> <https-origin> rotate-legacy <maintenance.next.env tuyệt đối>`. CLI dùng credential cũ để nhận challenge và đổi sang credential trong file kế tiếp. Sau đó chạy lại CLI với `BIBI_MAINTENANCE_ENV_FILE` trỏ vào file kế tiếp và bỏ hai đối số cuối. Probe phải qua login, RBAC, refresh/logout và analytics trước khi đổi tên file kế tiếp đè lên `maintenance.env` trong cùng thư mục. Giữ nguyên `RELEASE_PROBE_SECRET`. Nếu bước đổi mật khẩu bị gián đoạn, kiểm tra file kế tiếp bằng probe đầy đủ trước khi thử lại credential cũ để tránh khóa probe.

## 5. Hosting và những thứ phải giữ

| Thành phần           | Giá trị                                                                   |
| -------------------- | ------------------------------------------------------------------------- |
| Website              | `https://bibistudio.vn`, gồm hostname www                                 |
| Document root        | `/home/vhplasti/bibistudio.vn`                                            |
| Release root         | `/home/vhplasti/bibi-deploy/production`                                   |
| Stable Passenger app | `production/app`, startup `app.cjs`, mount `/api`, Node24                 |
| Runtime bin          | `/home/vhplasti/nodevenv/bibi-deploy/production/app/24/bin`               |
| Baseline             | `production/releases/baseline`, routing `production/baseline.htaccess`    |
| Receiver/config      | `/home/vhplasti/bibi-deploy/tools/receiver.cjs`, `production/config.json` |
| SSH                  | `vhplasti@h217103.tino.org:22`                                            |

`/node-test` vẫn là app riêng hiện có. Giữ `.well-known`, catalogue và website vhplastic.com trên cùng tài khoản. Public `_bibi` trỏ frontend của current, `/assets` giữ assets có hash cho tab cũ. Source release nằm ngoài document root.

Deploy tool làm mới mtime của các file public không có hash mỗi lần activation/rollback vì LiteSpeed đã từng giữ index cũ có cùng kích thước/mtime epoch. Nội dung artifact và checksum không đổi; assets có hash được giữ nguyên. Marker thời gian theo môi trường tăng ít nhất một giây để đổi nhanh/rollback cũng không dùng lại bytes cũ.

Quota hiện cấu hình 4 GiB/môi trường, kiểm tra thêm disk space/extraction/runtime headroom. Assets có hash chưa tự prune, giữ lâu hơn tối thiểu 30 ngày; quota sẽ chặn upload mới khi hết ngân sách. Kiểm tra dung lượng trước khi tăng quota hoặc dọn file đã hết hạn.

## 6. Truy cập và bootstrap

Secret hoạt động là `DEPLOY_SSH_KEY` trong GitHub environment `production`. Key riêng có `restrict` và forced-command receiver cố định config production; không phải shell tùy ý. Private key không nằm trong Git/chat/log. Host ED25519 được pin trong deploy client, fingerprint đã đối chiếu qua cPanel: `SHA256:92PBre+MLZdaWoqr7qS8vtHaj8aiCXIDpKlOrZJ5p90`. Không dùng `StrictHostKeyChecking=no`.

Deploy tools ở `/home/vhplasti/bibi-deploy/tools`, ngoài archive ứng dụng. Sửa `ops` cần kiểm tra source và bootstrap qua cPanel với đúng commit/checksum; deploy ứng dụng không tự ghi đè receiver. Bản `deploy.cjs` hiện đã bootstrap từ `032ec991fe11673b8a00298c0276fbcad59fa83b`, SHA256 `52132e6231d0360f61608fd12e8b6431780342f4e4402fbc6bc8950ab93bba53`; stable Passenger và visitor-context/PHP tools cùng source. Thay đổi production-only ở workflow/scripts không cần đổi tool này.

Khi một bước deploy lỗi, log của run Deploy production nêu lý do, không cần vào hosting:

- `npm ci` (cài thư viện backend của bản mới, chạy với `--loglevel=verbose`): `npm ci failed: stopped at the 180 s limit` hoặc `exit code N`, kèm tối đa 25 dòng cuối npm đã in.
- Bước tự kiểm tra (probe): `Private database probe failed (exit code 1; step "version"; SyntaxError, after GET /api/version HTTP 200)`. Tên bước, request cuối và mã HTTP là chữ cố định; lỗi chỉ được nêu bằng tên lớp và mã lỗi (`TypeError ECONNRESET`, `TimeoutError`), không bao giờ in thông báo lỗi, vì thông báo có thể chứa host hay tài khoản DB.
- Các lệnh riêng tư khác (migrate, backup, ...) chỉ thêm cách kết thúc: `exit code N` hoặc `stopped at its time limit`.

Tên bước của probe nằm trong backend của release, nên chỉ có ở release build sau thay đổi này; phần `npm ci` và cách kết thúc nằm trong deploy tools, có hiệu lực sau khi bootstrap lại. Mới kiểm bằng test trên máy phát triển, chưa kiểm trên hosting.

Header bảo mật của trang tĩnh (HSTS, `nosniff`, `Referrer-Policy`, CSP ở chế độ Report-Only) nằm ở hai nơi giống hệt nhau, có test giữ đồng bộ: `public/.htaccess` đi theo mỗi release nên có hiệu lực ngay sau một lần deploy thường cho HTML và file trong `_bibi`; `ops/frontend.htaccess.template` phủ thêm `/assets` nhưng chỉ có hiệu lực sau khi bootstrap lại deploy tools. Smoke in cảnh báo, không làm deploy thất bại, nếu trang thiếu các header này. `/api` dùng header của Helmet.

File có hash trong `/assets` được cache một năm kèm `immutable`: `ops/deploy.cjs` ghi `assets/.htaccess` ngay trong thư mục assets dùng chung mỗi lần activation/rollback và xóa file này khi quay về baseline. Quy tắc không nằm trong release vì bước gộp assets coi mọi file trong `frontend/assets` là bất biến và sẽ từ chối bản sửa sau này. Vì thuộc deploy tools, thay đổi chỉ có hiệu lực sau khi bootstrap lại; trước đó hosting vẫn trả `max-age=604800` mặc định và smoke in cảnh báo, không làm deploy thất bại. Mới kiểm trên Apache `httpd:2.4`, chưa kiểm trên LiteSpeed thật.

API công khai `/api/public/*` trả `Cache-Control: public, max-age=60` cho phản hồi thành công; 404 và lỗi giữ `no-store`. Nội dung vừa sửa trong admin có thể hiện trễ tối đa một phút trên trình duyệt đã mở trang đó.

Migration nội dung: backend và `ops/content-metadata.cjs` chấp nhận schema mới hơn bản đóng gói đúng một bước. Backend coi nội dung là sẵn sàng khi mọi phiên bản nó biết đều `complete` và các phiên bản mới hơn cũng `complete`; nhờ vậy release này là đích rollback hợp lệ sau khi phiên bản 3 chạy. Tools trên host chỉ nhận file thứ ba tên `003_content_catalogue.sql` sau khi bootstrap lại từ commit có thay đổi này. Release đầu tiên mang migration thứ ba vì thế cần hai điều kiện: release có thay đổi này đã lên production, và deploy tools đã bootstrap lại. Thiếu điều kiện thứ hai, receiver từ chối upload với `Invalid content metadata`, production không đổi.

Migration nội dung thứ ba (`003_content_catalogue.sql`) chỉ thêm: bảng `product_types`, cột `translations` và `image` trên `product_categories`, cột `attributes` trên `products`; không sửa hay xóa cột cũ. Chưa chạy trên production. Sau khi chạy, đích rollback hợp lệ là release có thay đổi "chấp nhận schema mới hơn một bước" ở trên hoặc mới hơn; release cũ hơn thế từ chối DB ở phiên bản 3. Rollback không gỡ bảng và cột mới: release cũ bỏ qua chúng, và các cột thuộc tính cũ (`dimensions`, `pages`, `material_*`, `format_*`, `occasion`) vẫn được ghi song song với `attributes` nên dữ liệu sửa ở bản mới vẫn đọc được ở bản cũ.

Loại sản phẩm có hai giá trị khác nhau: `code` lưu trên `products.product_type` và không đổi được sau khi tạo, `slug` là đường dẫn trang công khai (`notebook` và `notebooks`). Bộ sưu tập dùng `product_categories.slug` cho cả hai. Seed chỉ thêm loại sản phẩm khi bảng còn trống và chỉ điền `translations`, `image`, `attributes` khi còn `NULL`, nên chạy lại không ghi đè nội dung đã sửa trong admin. Trang công khai lấy hai danh sách này từ `/api/public/product-types` và `/api/public/collections`; khi API lỗi hoặc trả danh sách rỗng thì dùng danh sách đóng gói trong `src/data/catalogue.ts`.

Tạo/cấp quyền key mới, mở rộng truy cập hoặc chuyển production lần đầu cần xác nhận phù hợp. Không đọc/in private key để điều tra một job lỗi.

Migration nội dung thứ tư (`004_customers_inventory.sql`) chỉ thêm `customers.representative`, `customers.extra` và bảng `stock_movements` với hai chỉ mục thời gian; không có khóa ngoại tới sản phẩm để giữ lịch sử khi xóa sản phẩm. Không xóa `products.reserved` hay dữ liệu khách hàng cũ. Chưa chạy trên production.

**Điều kiện bắt buộc trước khi Approve release mang migration 004:** chạy script bootstrap deploy tools trong terminal cPanel, từ merge commit có `ops/content-metadata.cjs` nhận đủ bốn file. Kiểm tra script pin đúng SHA của merge commit và SHA256SUMS của các tools; chỉ Approve sau khi bootstrap và kiểm tra checksum trên host hoàn tất thành công. Upload ứng dụng không cập nhật tools trong `/home/vhplasti/bibi-deploy/tools`, nên không thay thế được bước này. Nếu bỏ qua, receiver cũ từ chối với `Invalid content metadata` và production không đổi.

Script bootstrap pin SHA và SHA256SUMS sẽ được tạo sau merge; bước cập nhật tài liệu này không tạo hoặc chạy bootstrap. Rollback dùng release trước đó có hỗ trợ schema mới hơn một bước; rollback không gỡ các bảng/cột mới.

Migration nội dung thứ năm (`005_product_seo_en.sql`) chỉ thêm hai cột `products.seo_title_en VARCHAR(100) NOT NULL DEFAULT ''` và `products.seo_description_en VARCHAR(320) NOT NULL DEFAULT ''` trong một ALTER; không dịch/backfill dữ liệu, không sửa tên/mô tả/SEO tiếng Việt, tồn kho hay số lượng đã giữ chỗ. Ledger thêm version 5 với một bước; capability nội dung và manifest vẫn là version 8. Hash DDL cuối của `products` thuộc migration 5; checksum và lịch sử 001–004 không đổi.

Trước release mang 005, người vận hành phải bootstrap lại deploy tools từ merge commit có `ops/content-metadata.cjs` nhận đủ năm file và kiểm tra SHA/checksum như quy trình trên; chưa thực hiện bước này trên hosting. Luồng release hiện có yêu cầu paired backup DB + private assets đã xác minh trước `content-migrate`, sau đó `content-status` phải trả `complete`, capability 8 và đủ năm checksum khớp manifest trước khi seed/activation. Không chạy DDL trên request API. Thay đổi này chỉ kiểm chứng trên DB test cô lập, chưa migrate production.

Nếu ALTER bị gián đoạn hoặc ledger `dirty`, dừng activation để kiểm tra DDL và paired backup; không tự reset ledger, đoán số bước hoặc tự bật `resumeDirty`. Không thêm cờ CLI recovery. Rollback ứng dụng không down-migrate và không xóa hai cột EN; dùng release trước có hỗ trợ ledger mới hơn đã hoàn tất, giữ paired backup cùng release tương ứng nếu cần phục hồi cả DB/private assets. Không dùng migration của release cũ để sửa DB có lịch sử mới hơn.

Migration nội dung thứ sáu (`006_blog_en.sql`) chỉ thêm cột trong hai ALTER theo thứ tự: `posts.title_en VARCHAR(255) NOT NULL DEFAULT ''`, `excerpt_en TEXT NULL`, `content_en LONGTEXT NULL`, `seo_title_en VARCHAR(100) NOT NULL DEFAULT ''`, `seo_description_en VARCHAR(320) NOT NULL DEFAULT ''`; sau đó `content_categories.name_en VARCHAR(191) NOT NULL DEFAULT ''`. TEXT/LONGTEXT nullable theo quy ước 002: NULL là ô trống, không buộc release cũ ghi thêm cột. Không DML/backfill trong 006; dữ liệu EN chạy riêng qua `content-seed` như mô tả bên dưới. Migration không đổi dữ liệu VI, tồn kho/reserved, media, tác giả, ngày xuất bản, revision hay các checksum/ledger 001–005. Ledger thêm version 6 với hai bước; capability nội dung/manifest vẫn là 8. Migration 6 sở hữu fingerprint cuối của `posts` và `content_categories`, kiểm tra fingerprint chủ cũ (2 và 1) trước từng ALTER; migration 5 vẫn sở hữu `products`.

**Điều kiện bắt buộc trước khi Approve release mang 006:** người vận hành bootstrap lại host tools từ merge commit đã review có allowlist đủ sáu file, kiểm tra SHA và SHA256SUMS theo quy trình ở trên. Upload ứng dụng không cập nhật `/home/vhplasti/bibi-deploy/tools`; tool cũ từ chối `Invalid content metadata` trước activation. Chỉ tạo gói bootstrap sau khi có SHA merge thật, không đoán SHA và không chạy bootstrap/deploy production trong bước phát triển này. Luồng hiện có giữ nguyên: paired backup DB + private assets đã xác minh → `content-status` → `content-migrate` nếu cần → `content-status` complete/capability 8/đủ sáu checksum khớp manifest → `content-seed` → đủ điều kiện activation. Chỉ kiểm chứng trên DB test cô lập, chưa migrate production.

Từ checkout merge thật đã review và không shallow, Minh/người vận hành phải tạo
offline bundle bằng `node scripts/seo-bootstrap.mjs --sha "$MERGE_SHA" --output "$BUNDLE"`.
Đối chiếu `SOURCE_SHA`, mọi entry trong `SHA256SUMS` và digest `checksumsSha256`
nhận qua kênh review tin cậy; sau đó Minh cài qua cPanel theo mục bootstrap ở trên.
Không dùng PR head thay merge SHA để duyệt production. Giữ biên nhận bootstrap,
paired backup DB/private assets và status complete/capability 8/bảy checksum;
đối chiếu match/drift/not-found counts đã review cùng biên nhận wording của Minh.
Thiếu bất kỳ bằng chứng nào thì chưa đủ điều kiện Approve, kể cả build/E2E xanh.
Yêu cầu rollback target `bd45a06` đã chứng minh tương thích: xem
[bằng chứng old-binary cô lập](i18n-review/README.md#rollback-compatibility-evidence)
và [cách dựng lại binary/harness từ git](superpowers/reports/2026-12-03-i18n-content-rollback.md#portable-reproduction).

Nếu 006 dừng ở 0/1/2 bước hoặc ALTER chỉ áp dụng một phần, giữ activation dừng; kiểm tra ledger/DDL và paired backup trước recovery có chủ đích, không tự đoán số bước hay sửa fingerprint. Rollback không down-migrate, không xóa cột EN và không dùng migrator cũ để sửa ledger mới. Release `bd45a06` (005) là đích rollback: backend cũ chấp nhận ledger 6 đã complete, bỏ qua cột mới và vẫn báo capability 8 với năm checksum đã biết. Host tools mới tiếp tục chấp nhận manifest prefix 001–005. Seed của release cũ có thể chạy lại theo lifecycle hiện có; nó phải giữ nội dung đã có, không ghi đè EN. Không coi test version tương lai giả lập là bằng chứng thay cho chạy backend/status và đọc public/admin bằng binary `bd45a06` thật trên DB đã lên 006.

Trong khi content version 6 còn `dirty`, release live `bd45a06` trả 503 `CONTENT_NOT_READY` trên readiness và các route nội dung admin; các public read vẫn hoạt động.

### Dữ liệu EN qua content-seed

POST `/api/posts` và PUT `/api/posts/:id` có giới hạn JSON tổng cộng **512 KiB**, chỉ parse sau xác thực/quyền/origin, đủ cho hai body VI/EN thông thường và phần metadata; đây là giới hạn request có chủ đích, không phải cam kết nhận toàn bộ sức chứa LONGTEXT. Hai body vẫn kiểm tra trần cột LONGTEXT (4.294.967.295 byte UTF-8), excerpt EN kiểm tra TEXT (65.535 byte); request vượt ngân sách JSON trả 413. Các route JSON thông thường khác giữ giới hạn 16 KiB (các ngoại lệ upload/import đã có không đổi). Log lifecycle chỉ chấp nhận report có tổng applied + alreadyFilled + alreadyApplied + skippedForDrift + notFound bằng số record của từng nhóm trong payload release.

`site/content-translations.en.json` là dữ liệu biên tập theo slug và SHA-256 của nguồn VI đã review. Build chọn asset bằng `SITE_DIR`, kiểm tra cấu trúc, giới hạn UTF-8 và round-trip sanitizer của từng body; sinh/copy `backend/content-translations.en.json` vào archive. Site không có asset tạo payload rỗng, không lấy bản dịch của BiBi. Manifest/capability vẫn là 8. Archive có 006 bắt buộc có asset JSON là regular file; bundle validator kiểm tra đầy đủ, CLI kiểm tra payload trước transaction. Manifest prefix 001–005 không cần asset; rollback bằng binary cũ bỏ qua nó và giữ EN đã có. Cần bootstrap **cả** `ops/content-metadata.cjs` và `ops/content-lifecycle.cjs` mới từ merge commit đã review; chưa tạo hoặc chạy bootstrap trên production.

**Quyết định cập nhật Task 3:** chỉ kiểm tra hash nguồn VI cho record còn ô EN có thể điền; không còn ô đề xuất không-rỗng nào có thể điền thì báo `alreadyFilled` trước, kể cả VI đã được biên tập sau lần fill. Khi còn ô cần điền mà nguồn VI không khớp hash thì **skip nguyên record**, thay cho quy tắc abort-on-drift trong kế hoạch ban đầu. EN và revision/updated_at của record đó không đổi, không điền một phần. Các record khác vẫn được điền. Slug không có trong DB được báo `notFound`, không INSERT hoặc khôi phục nội dung đã xóa. Payload sai cấu trúc, vượt giới hạn hoặc lỗi SQL/transaction vẫn fail closed; lỗi ghi rollback toàn bộ transaction seed/fill, không trả report thành công.

Fill chạy trong cùng transaction seed ở cả nhánh DB có posts và nhánh seed mới. Lock ledger 006 trước, rồi lock theo loại record và slug có thứ tự ổn định. Chỉ điền cột EN là SQL NULL hoặc chuỗi **đúng rỗng** (`OCTET_LENGTH=0`, không dùng so sánh collation bỏ qua dấu cách); giữ nguyên EN khác, kể cả whitespace. Giá trị EN đề xuất rỗng không gây ghi. Chỉ record thực sự điền EN mới tăng revision/updated_at, để editor cũ bị revision conflict; không sửa VI/factual fields, stock/reserved, media, author hay ngày publish/create. Sau lần đầu xử lý record với payload, replay không điền lại ô admin đã xóa, kể cả nguồn VI còn khớp. Lần đầu gặp record đã đủ EN chỉ ghi marker, không tăng revision/updated_at của record.

CLI in `{ok:true,inserted,english:{products,posts,categories}}` sau commit; `inserted` giữ ý nghĩa lịch sử là tổng số lần ghi row nội dung của seed/backfill, không đếm ghi metadata marker. Mỗi nhóm EN báo `applied`, `alreadyFilled`, `alreadyApplied`, `alreadyAppliedSlugs`, `skippedForDrift`, `driftSlugs`, `notFound`, `notFoundSlugs`; tính theo record, không phải số cột. `alreadyFilled` nghĩa là không còn giá trị EN đề xuất không-rỗng nào có thể điền, không phải bằng chứng readiness/indexability. Deploy/rollback lifecycle in event JSON `content-english-backfill` kèm releaseId và report thực sau commit, trước activation; từ chối report thiếu một trong ba nhóm, count không phải số nguyên an toàn không âm, hoặc danh sách slug không khớp count. Host tool vẫn đọc report cũ chưa có `alreadyApplied` như 0 để inspect/rollback tương thích; không được chạy seed bằng binary 006 trước bản one-shot để giữ clear, vì binary đó không đọc marker. Log build `BIBI_RELEASE.englishContentRecords` chỉ đếm record trong **payload**, không giả là số đã áp dụng lên DB.

Trên DB test mô phỏng nguồn live đã capture, lần đầu áp dụng **74 products, 11 posts, 3 categories**, replay áp dụng 0. Production cần đối chiếu report thực; nếu VI đã sửa thì xem danh sách drift thay vì kỳ vọng ghi đè. Fresh BiBi seed giữ 10 bài VI gốc: posts `applied=9`, `skippedForDrift=1` (`cam-nang-chon-but-viet-cho-tung-nhu-cau` có ảnh thứ ba chỉ ở live), `notFound=1` (bài live-only); không tạo bài thứ 11. Cả 74 products fresh seed đã có EN reviewed và được giữ nguyên, báo `alreadyFilled=74` dù nguồn VI frozen khác live. Ba content categories được điền. Seed legacy không truyền payload vẫn hoạt động; blank-site dùng payload EN rỗng. Chưa migrate, fill hay deploy production. Minh đã giao toàn quyền merge lúc 2026-12-03 21:32 (“tôi cho bạn toàn quyền, tới khi deploy thì hay hỏi tôi”); bảng VI/EN là thông tin tham khảo, không chặn merge. Trước deploy vẫn hỏi Minh.

**Dry-run chỉ đọc trước khi xin duyệt production:** người vận hành dùng backend của release candidate đã build/kiểm tra (không activate), với private env thật ở ngoài webroot:

```sh
NODE_ENV=production BIBI_PRIVATE_ENV_FILE=/absolute/path/to/private/config.env node /absolute/path/to/candidate/backend/dist/content/cli.js english-preview
```

Lệnh chỉ đọc payload EN của candidate và DB đích, không gọi seed/migrate, không thêm bài live-only hoặc thay đổi dữ liệu/ledger. Nó chạy transaction `REPEATABLE READ`, `WITH CONSISTENT SNAPSHOT, READ ONLY` rồi rollback; không lấy row locks. Hỗ trợ DB đã có migrations 001–005 nhưng chưa có 006: chỉ các cột EN của 006 chưa tồn tại được coi như rỗng trong dự báo; không tạo cột. Output `{ok:true,dryRun:true,english:{products,posts,categories}}` dùng cùng bộ đếm/slugs với fill thật, nhưng `applied` nghĩa là **sẽ điền**. Lưu output, đối chiếu kỳ vọng 74/11/3 và quyết định xử lý mọi drift trước khi xin Approve; không sửa payload/hash để che drift. Preview không thay thế paired backup, schema verification, bootstrap hay approval. DB có thể được biên tập sau snapshot nên fill thật vẫn kiểm tra hash và lock lại, report lúc deploy có thể khác; không coi preview là bảo đảm hoặc quyền ghi. Chưa chạy lệnh này lên production trong phát triển.

**Kiểm tra body quá phức tạp trước deploy (chỉ đọc):**

```sh
NODE_ENV=production BIBI_PRIVATE_ENV_FILE=/absolute/path/to/private/config.env node /absolute/path/to/candidate/backend/dist/content/cli.js rich-content-preview
```

Lệnh không cần payload EN, không seed/migrate/ghi dữ liệu, chỉ `SHOW COLUMNS` và `SELECT` theo keyset 500 rows. Quét tất cả posts (kể cả draft và future), cả VI/EN, hỗ trợ DB chưa có cột `content_en`. Output `{ok:true,dryRun:true,richContent:{limits:{tags:2000,depth:40},scannedPosts,overLimitPosts,vi,en,posts:[{slug,locales}]}}`; `overLimitPosts` đếm post duy nhất, `vi`/`en` đếm body từng ngôn ngữ. Chỉ html-v1 có giới hạn HTML; legacy/plain text chứa dấu `<` không bị tính là thẻ. Lưu output để duyệt trước deploy; dữ liệu có thể đổi sau preview. Chưa chạy lên production. Body lưu sẵn vượt giới hạn không bị xóa: public hiển thị nguồn HTML dưới dạng văn bản đã escape. Admin mở textarea mã HTML kèm cảnh báo tiếng Việt, không chạy parser; giữ nguyên body vẫn lưu được metadata và bảo toàn bytes. Body mới hoặc đã sửa còn vượt giới hạn bị từ chối; sửa đơn giản hóa trong textarea rồi lưu bình thường. Không tự đổi dữ liệu khi load.

**Độ trễ publication sau sửa/xóa EN:** detail/list đọc dữ liệu hiện tại;
memo readiness dùng fingerprint title/body, không phụ thuộc revision.
`/api/public/blog-readiness` cache kết quả toàn cục 60 giây; detection của list có
thể chờ cache này hết hạn sau sửa/xóa EN. Sitemap giữ
generation tối đa 60 giây, failure backoff 5 giây; chờ cache hết hạn trước đối chiếu
hai transport. Head client sau navigation phải khớp SSR, không giữ robots/hreflang
của bài trước. Xóa EN trả bài về VI fallback/noindex, bỏ EN sitemap/alternate sau
expiry, không xóa VI hay đổi slug. Detection dùng session mới để kiểm tra; preference
đã lưu vẫn thắng và lookup âm được nhớ theo path trong session. Backfill là one-shot
theo từng slug và digest payload: cùng payload không điền lại EN admin đã xóa.
Digest mới có thể điền các ô còn rỗng nếu nguồn VI vẫn khớp, không ghi đè EN đã có.
Marker `_englishBackfill` nằm trong JSON metadata của ledger migration 006,
giữ nguyên mọi DDL hash/checksum, không thêm migration. Marker và EN commit/rollback
cùng transaction; record thiếu hoặc drift chưa bị đánh dấu. Record đã đủ EN khi
gặp payload lần đầu cũng được đánh dấu để lần clear sau không bị điền lại.
Report thêm `alreadyApplied`/`alreadyAppliedSlugs` cho record đã tiêu thụ payload
nhưng hiện có ô rỗng; tổng các nhóm đếm vẫn bằng số record payload.
`english-preview` chỉ đọc cả marker, kể cả trước 006, không tạo marker hay ghi dữ liệu.
Rollback không xóa cột/EN đã nhập. Sửa VI trong khi chạy binary cũ không làm mất EN:
sau roll-forward, EN cũ vẫn có thể được tính ready dù đã lệch nguồn VI mới.
Review lại EN trước khi re-deploy; readiness không chứng minh bản dịch còn đúng nguồn.
`english-preview`, `rich-content-preview` và
biên nhận match counts không thay thế xác nhận deploy của Minh hoặc chứng minh backup.

### Homepage Hero Slider — migration 007

Hero RBAC follow-up keeps identity schema **5** (no migration 006). Its one-time
legacy `homepage.*` → `hero.*` grant copy runs in the existing `content-seed`
transaction under the content-007 ledger lock and records
`_heroPermissionsBackfill: { schema: 1 }` alongside existing DDL fingerprints.
Later seeds, including rollback/roll-forward, never re-grant revoked Hero access.
This uses the one-shot `_englishBackfill` precedent from `7ea3b66`, not the
identity-005 security boundary from `d7e3ce6`. Identity migration 004 shipped with
the guarded auth tooling (`1c66458`); neither precedent justifies increasing the
identity ceiling for module permission data. All original SQL checksums and
schema compatibility guards remain unchanged. On the existing 007-capable host,
normal production deploy performs backup → identity migrate/seed/status at 5 →
content status/seed → activation; previous main stays a valid rollback target.
No bridge release or new host-tool bootstrap is required for this RBAC follow-up.

`007_homepage_hero.sql` chỉ thêm `page_blocks`, `hero_slides`, FK/index và check constraints; không seed hero, không sửa VI/EN hay checksum 001–006. Capability/manifest vẫn là **8**, ledger hiện tại có **bảy checksum**. Không có DDL trong request; trang chủ không có dữ liệu hiệu lực giữ hero cũ. Lịch xuất bản/hết hạn được API tính theo UTC, cache thành công tối đa 60 giây; lỗi không cache. Client giữ dữ liệu tốt gần nhất khi refresh lỗi, không dùng lỗi refresh làm lệnh tắt hero.

Trước Approve, chủ vận hành phải lấy **merge SHA thật đã review** (không dùng PR head), tạo bootstrap bundle pin SHA và SHA256SUMS theo quy trình ở trên, xác minh cả `SOURCE_SHA`, hash manifest checksums và từng file trước khi cài tools. Host metadata/lifecycle phải nhận prefix đủ 001–007; receiver sáu file từ chối `Invalid content metadata`. Upload ứng dụng không cập nhật tools. Trình tự bắt buộc: paired backup DB **và private media** có biên nhận xác minh → status → migrate nếu cần → status `complete`, capability 8, bảy checksum khớp candidate → seed idempotent → activation. Không đoán SHA, không tạo/chạy bootstrap hay deploy production trong phát triển; backup/approval vẫn do chủ vận hành xác nhận.

Rollback ứng dụng không down-migrate và không xóa hero/media. Harness riêng chạy binary thật `bd45a06` (005) và `721a6ec` (006) trên DB test đã lên 007; status/read/seed cũ phải giữ nguyên hero, media và các ô EN đã xóa cùng marker one-shot 006. Migrator cũ phải từ chối ledger mới hơn, không dùng nó để sửa schema. Old frontend không hiển thị slider CMS; dữ liệu vẫn được giữ để roll-forward. Phục hồi DB cần paired backup tương ứng, không trộn DB và thư mục media từ hai thời điểm.

WebP tĩnh được phục vụ bằng **bytes gốc**, chưa tạo derivative/responsive resize ở runtime; không thêm Sharp runtime. WebP chỉ nhận chunk allowlist đúng thứ tự, từ chối animation và EXIF/XMP; ICC profile phải hợp lệ. **Follow-up:** strip/normalize EXIF cho JPEG/PNG (gồm GPS), kiểm tra orientation và quy trình export trước khi triển khai việc chuyển ảnh; hiện chưa hứa metadata của JPEG/PNG được loại bỏ. Derivative pipeline là công việc riêng, không thay thế art-directed desktop/tablet/mobile hiện có.

Gate thủ công: `node scripts/check.mjs e2e hero` (không tự thêm vào suite mặc định). Rollback bắt buộc, không skip:

```sh
export HERO_EVIDENCE=/absolute/persistent/evidence
# Repository must be non-shallow. Detached worktrees, no fake version flags:
git worktree add --detach "$HERO_EVIDENCE/old-bd45" bd45a06664f15ce07cabb1e5e39777568e547371
git worktree add --detach "$HERO_EVIDENCE/old-721" 721a6ec
npm ci --prefix "$HERO_EVIDENCE/old-bd45/backend"
npm ci --prefix "$HERO_EVIDENCE/old-721/backend"
npm --prefix backend run build
BIBI_REQUIRE_HERO_ROLLBACK=1 \
  BIBI_ROLLBACK_BACKEND="$HERO_EVIDENCE/old-bd45/backend" \
  BIBI_HERO_PR30_BACKEND="$HERO_EVIDENCE/old-721/backend" \
  node --test backend/test/hero-rollback.test.mjs scripts/content-release.test.mjs
```

Harness so sánh source với git objects rồi biên dịch lại từng backend trước khi import; lưu SHA/path/hash binary và kết quả không có credentials dưới `HERO_EVIDENCE`. Env DB test tạm thời có mode 0600, không đưa vào git hoặc chia sẻ evidence công khai. Chạy gate này chỉ chứng minh local/test compatibility, không chứng minh bootstrap/rollback production đã thực hiện.

## 7. Staging đang tắt và cách bật lại

Staging hosting cũ vẫn được giữ tại `/home/vhplasti/staging.bibistudio.vn`, release root `/home/vhplasti/bibi-deploy/staging`. Hostname tạm `bibi-staging.103-130-217-103.sslip.io` đã dùng được DNS/HTTPS; domain `staging.bibistudio.vn` chưa resolve DNS công khai khi nghiệm thu. Staging không thuộc luồng phát hành hiện tại.

Để khôi phục luồng staging → production:

1. Kiểm tra lại hosting/DNS/HTTPS, Node app, secret và main-only environment staging. Hostname tạm phụ thuộc DNS bên ngoài; có thể đổi BASE_URL sau khi domain chính được xác minh.
2. Chuyển `.github/workflows-disabled/staging.yml` về `.github/workflows/staging.yml`, bật lại workflow trong GitHub nếu đang disabled.
3. Đổi `REQUIRE_STAGING_BEFORE_PRODUCTION` thành `true` trong `scripts/release-policy.mjs`. Cả validation GitHub và checksum client cùng dùng chính sách này; phải khôi phục gate staging, không chỉ chuyển YAML.
4. Cập nhật policy tests theo chế độ mới, chạy check/actionlint và main CI/staging thật. Chỉ promote sau successful staging evidence đúng artifact ID/checksum; không suy luận từ build.

Không xóa domain, key, secret hoặc các run cũ chỉ để làm sạch sidebar GitHub. Lịch sử staging có thể còn hiển thị dù workflow đã tắt.

## 8. Bằng chứng đã có và xử lý lỗi

Đây là các mốc nghiệm thu lịch sử, không phải nguồn trạng thái live:

- Windows local FE/BE/watch/recovery/debug inspector/stop và artifact preview đã thử thật; Linux CI/check/build và actionlint đã đạt.
- [Production20f9f2a](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41173071609) đạt HTTP/browser/images/old-client, FE/BE cùng release; www và `/node-test`200.
- [Rollback baseline](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41168044956) và [khôi phục release](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41168281680) đã thử qua gate thật; checksum baseline index khớp qua HTTPS.
- [Staging20f9f2a](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41170107813) đạt sau sửa LiteSpeed cache. Trước đó fixture503 tự rollback và run cũ bị từ chối; [run41168646955](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41168646955) giữ nguyên trạng thái lỗi để ghi nhận bug cache và recovery.
- Production-only đã nghiệm thu bằng [CI main41188480787](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41188480787) và [manual production41188651522](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41188651522), release `0bc74538db34e673123370cfc422f449e7823533-41188480787`, không có staging deployment cho SHA này. HTTP/browser/images/old-client đạt; kiểm tra độc lập FE/BE khớp, www/API200. Receipt giữ bản trước20f9f2a để rollback. Đây không phải một lần diễn tập rollback mới.
- Bộ13 mockup sổ bản đồ đã phát hành ngày01/11/2026 bằng [CI main41255894313](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41255894313) và [production41261096084](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41261096084), release `e1df4d2348eb9e06426afd7584c86a982c8f3278-41255894313`. Workflow và kiểm tra độc lập đạt:13 detail đúng tên/ảnh,13 WebP khớp bytes/SHA256, FE/BE khớp, www và node-test200, tab cũ tải2 assets không dùng cache. Receipt giữ bản trước0bc7453; không diễn tập rollback mới.

- Admin và các chỉnh sửa responsive đã phát hành ngày02/11/2026 qua [CI main41388721286](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41388721286) và [production41388994773](https://github.com/quangminhit1102/bibistudio-2026/actions/runs/41388994773), release `4c6e07014824cb8d1020875439cba3d153077d8e-41388721286`. CI Linux98 admin +55 tooling/API đạt, build/artifact chính thức đạt. Workflow và kiểm chứng độc lập đạt: FE/BE/www khớp, API JSON404, ảnh Đà Lạt khớp SHA256/source và browser decode, admin/pages/popup/mobile hoạt động, old-client asset khớp bytes/hash, `/node-test`200. Receipt giữ bản trước `4c791499859ea42bbb7214c7bd3e222b2a6a4a57-41274633689`; không diễn tập rollback mới. Admin vẫn là demo IndexedDB, Express chưa nhận nghiệp vụ quản trị. [Biên bản chi tiết](superpowers/reports/2026-11-02-admin-production-release.md).
  | Lỗi                  | Kiểm tra đầu tiên                                                                                               |
  | -------------------- | --------------------------------------------------------------------------------------------------------------- |
  | Local không chạy     | Node24, npm ci, cổng5173/3001/9230                                                                              |
  | API trả HTML         | Passenger mount/routing, content-type, `/api-test`                                                              |
  | Ảnh lỗi              | URL catalogue, file/signature và browser decode                                                                 |
  | Artifact bị từ chối  | CI main push/repository/SHA, artifact name/ID/expiry, sidecar SHA256                                            |
  | SSH lỗi              | Environment secret, key scope, host pin, preflight; không mở shell rộng hơn                                     |
  | FE/BE lệch           | `/api/version`, `/version.json`, HTML script và mtime thực tế, log rollback                                     |
  | Deploy lỗi           | Đọc lỗi đầu tiên và kết quả recovery; `ROLLBACK FAILED` cần xử lý ngay                                          |
  | CI đạt, không deploy | Run bị skipped: `AUTO_DEPLOY`, `[skip deploy]`; notice "Skipped": main có commit mới hơn; chờ Approve: reviewer |

Agent cần đọc tài liệu này trước khi đổi local/CI/deploy/rollback; xác định release/môi trường, kiểm tra trước/sau, báo rõ commit/build/run/live state và giới hạn chưa kiểm chứng. Lệnh package.json, workflow source, response HTTP và kết quả browser là bằng chứng vận hành.

Luồng `deploy/cpanel-prod`/`deploy:cpanel:prod:push` cũ chỉ lưu lịch sử ở [cpanel-artifact-deploy.md](cpanel-artifact-deploy.md). Không chạy song song để tránh ghi đè routing release mới; không force-push lịch sử Lovable.

### Classic homepage hero import

The sixth Hero Slider layout, **Classic**, shares the legacy homepage markup and
carousel. Copy stays on the first effective slide; all effective slide images
rotate, respecting desktop/tablet/mobile selection. Newline-separated title
lines wrapped in `*...*` use the italic accent treatment in Classic. Other
layouts display ordinary title text without the line markers. The Classic
default interval is 5500 ms, with the legacy 1800 ms image transition and parallax.

`site/homepage-hero.seed.json` owns the optional bilingual import. Content-seed
generation compiles it to `backend/src/content/homepage-hero.generated.ts`;
the existing deploy-time content CLI supplies that payload to the transactional
seeder. The catalogue seed JSON stays byte-stable. A site without the source
payload (including the blank site) compiles an undefined payload and imports no
hero. No migration or host-tool bootstrap is required.

The canonical hero block's existence is the consumed marker: existing blocks,
including disabled or empty blocks, and their slides are never updated. First
import creates one enabled Classic block and five active slides in legacy order.
The migration-007 ledger row serializes concurrent seeds; it is only locked, not
modified. Block and slides commit atomically. Deleting slides does not delete
the block and never causes re-import.

The desk uses `/share-home.jpg`. The responsive-image configuration's
`publicPaths` maps stable public references to byte-identical bundled originals;
the build rejects mismatched aliases. The desk therefore uses the same emitted
original and AVIF/WebP variants as the legacy hero, without a duplicate image set.
Other configured public catalogue paths retain their existing responsive records.

Pre-classic `9ff7174` rejects the unknown layout in its public homepage API
(HTTP 503), while its frontend's existing failed-fetch handling renders the
legacy homepage (HTTP 200) in both locales. Rollback preserves the Classic block
and slides; roll-forward does not reseed them. The dedicated regression accepts
`BIBI_CLASSIC_ROLLBACK_ARTIFACT` pointing at the actual built pre-classic release.

### Hero designer 008

See [Hero designer v1](hero-designer.md) for the additive design/legacy-layout
storage contract and tested prior-binary rollback. Content capability stays 8;
ordered migration inventory becomes 001–008. Bootstrap reviewed merge-SHA host
tools (notably the metadata allowlist) before deploying: the seven-file receiver
correctly rejects the new archive. Identity remains 5. Existing backup, dirty-DDL
recovery, approval and guarded activation/rollback procedures are unchanged.

### ERP P1: R0 rollback floor and frozen 009

See [ERP P1 acceptance](erp-p1-acceptance.md) for the isolated upgrade,
rollback, verified restore and operation replay receipt.

**Production is still schema8.** The checks below are isolated local packaging
and restore checks, not a production bootstrap, migration or activation receipt.
Identity schema stays unchanged. Do not use the old 008-only tools to receive a
nine-file artifact, and do not migrate9 before installing/rehearsing R0.

| Artifact | Required / compatible | Default target | ERP writes |
| --- | --- | --- | --- |
| R0 (default build) | 8 / 9 | 8 | off |
| Explicit `--content-profile erp9` build | 9 / 9 | 9 | private operator only; no public ERP routes |

Both artifacts contain `backend/content-capability.json`, **all nine** ordered
SQL assets and their checksums in `manifest.content`. Files001–008 are unchanged.
The frozen009 SHA-256 is
`2803eb9d00557ed1d6900c0f8c0128968c83661d76f0567ee38ef8d2f1d56061`.
Backend and host tools pin this hash independently: editing009 and regenerating
a manifest does not make it deployable. Any approved009 change before release
requires recomputing both pins; after release it requires a new migration.
Bundles/receiver also require compiled `dist/content/cli.js` and
`dist/content/backup-proof.js`. Changing the build profile never edits the
source capability file.

**Pause auto-deploy before merging:** set `AUTO_DEPLOY=false` or use
`[skip deploy]` for the merge, and keep automatic promotion paused until the
tools bootstrap is verified. Bootstrap from the **reviewed merge SHA**, then
promote the R0 application release manually; merging alone must not deploy it.
The skip marker applies only to that merge. If automatic deployment is still
enabled, include it on every subsequent merge until bootstrap is verified.

**Owner-run tools bootstrap before approving the first R0 release:** use that
exact reviewed merge SHA and the complete generator/checksum/install procedure
above. `/home/vhplasti/bibi-deploy/tools` is a separate installed copy, not
updated by an application upload. Required inventory is **every tracked `ops/`
file from `git ls-tree -r --name-only "$MERGE_SHA" ops`**, including dependency
locks, templates, PHP, Passenger, metadata, lifecycle, release and receiver
helpers, plus exactly these external proof/generator dependencies:
`scripts/seo-host-proof.mjs`, `scripts/runtime.mjs`,
`scripts/seo-bootstrap.mjs`. In particular do not omit the new
`content-metadata.cjs` (001–009 allowlist, frozen hash, R0/ERP9 rules),
`content-lifecycle.cjs` (installed-version rollback floor), `receiver.cjs`
(profile/assets/compiled-proof checks), or `database-lifecycle.cjs` (bounded
five-minute content migration/backup execution).

Retain `SOURCE_SHA`, generated `SHA256SUMS` and independently supplied
`checksumsSha256`; verify every entry before installation and the installed
bytes afterward. Installer must reject missing/extra inventory entries and
symlinks before any installation write, and copy only verified entries. It must
syntax-check the CJS tools, back up the old tools and Passenger, atomically replace tools, copy
Passenger **last**, and print `BOOTSTRAP_VERIFIED <reviewed SHA>`. Bootstrap
does **not** restart, activate, migrate, deploy, or switch release pointers.
No future merge SHA or installer checksum is prescribed here.

**Schema8 deployment / rollback rehearsal:** retain the exact current production
release ID/archive and paired backup in the operator receipt. After tools
bootstrap, deploy R0 through the existing guarded workflow: paired DB/private
profile-assets backup and empty-verifier restore proof → status → migrate only
if needed → status → Website seed → probes → activation. R0 status reports
`installedVersion:8`, capability `8/9/8`, `erpWrites:false`, `ready:true`.
The ninth packaged asset is not executed. While the database is8, supported
tooling still permits returning to the retained original8 release (normal
checksum/probe gates apply); rehearse that round trip before any9 migration.
Reinstall R0 and retain its exact release identity as the new rollback floor.
Supported tooling pins the verified release ID in `erp-rollback-floor.json` under
the deploy root before leaving R0 or upgrading to9. Retention never removes this
release, even after five newer successful releases. Do not remove the pin or its
release directory; later status/rollback checks use that R0 as the nine-aware
observer even if the current release has no content metadata.

**Explicit9 upgrade:** use only the reviewed explicit writer artifact in the
existing maintenance deployment path. `content-status` reports installed schema
integrity separately from writer readiness: clean8 is `state:complete` but
`ready:false` for ERP9. Lifecycle refuses8→9 unless the current floor is a
verified R0 artifact compatible with both8 and9. Its existing paired backup
gate remains mandatory; the writer `content-migrate` additionally invokes the
native paired backup/restore adapter itself (caller JSON is not a backup).
Maintenance config must have the measured `DB_BACKUP_FLAVOR`, native tools,
`DB_VERIFY_NAME` naming a **distinct empty** verification database, private
profile-assets directory and quota for the paired dump/assets/verifier. It reads
release identity from the packaged manifest, never from a caller-supplied proof.
The adapter binds its connection, dump and inventory to the same checked source.
Dump → isolated restore → exact source schema, table inventory/checksum and
revision comparison → profile verification → re-dump digest must succeed
**before**009 DDL. Under the migration lock it flushes the private source8 proof
and records its hash in the existing schema8 migration metadata
(`ddl_hashes.erp_upgrade_backup`) before advancing. After009 completes it persists
the proof in `erp_backup_receipts`; failure to persist forbids activation.
Every writer activation, including a clean9 retry, requires this durable source8
evidence. A failed receipt INSERT can recover the matching private proof and
persist it; absent, altered or unbound evidence stops activation rather than
silently succeeding on9. Retain the private backup directory across retries.
Preflight runs before pinning evidence and repeats under the migration lock.
To replace evidence left by an older failed attempt, the private adapter accepts
`migrateContentForDeployment(pool, migrations, backupOptions, { replaceUnstartedEvidence: true })`.
Replacement requires complete8 with no009 migration row or009-created tables;
it re-verifies a fresh backup and is never automatic after009 starts.
Status must then be complete9, ERP9-ready, with every checksum exact. Website seed must not create
ERP masters, documents, operations, or balances.

**PF09 handoff to Tasks13/14:** `createContentBackup` produces private paired
evidence and a closure-owned `persist()`; only a successful native restore can
produce it. Source8 proof is saved privately before DDL and persisted once009
creates the receipt table, **not** accepted as publication proof. On complete9,
the writer's private `content/cli.js backup` creates/persists a fresh source9
proof (same `BIBI_PRIVATE_ENV_FILE` maintenance configuration and packaged
manifest). `verifyContentBackupReceipt(connection, receiptHash)` takes a hash,
not a caller object, and validates the stored canonical evidence, database
identity, source schema/checksums, release and dump/asset hashes, actual retained
backup files/assets, one-hour expiry and current ERP data revision. The publisher
must call it on its own locked publication connection/transaction; it locks the
aggregate control before the receipt. A source8, absent, stale, foreign,
expired or tampered receipt fails closed. Keep these proofs/paths private.

**Application rollback after ERP writes:** supported tooling uses a nine-aware
observer and permits R0 against the exact complete9 prefix, keeping ERP writes
off without undoing ERP tables/data. It rejects installing/activating an
original8 artifact or any pre-content release on9 _before invoking that old
artifact's seed/migrate path_. Intermediate legacy releases cannot bypass the
pinned observer or lower the R0 floor.
This is a tooling refusal, not a claim that the historical binary gained new
behavior. Once9 is installed, returning to original8 requires an owner-approved
full paired restore to8, not an application-only rollback. Rolling back to R0
does not restore the database or roll back post-backup writes.

**Failure / restore:** stop on any dirty step, fingerprint, singleton seed,
asset, backup or probe failure; keep maintenance/write freeze and retain the
failed artifact, checkpoints, hashes and private logs. Do not edit ledger step
counts, adopt unrecorded DDL, down-migrate, or retry automatically with original8.
For lossless recovery, first restore the selected matched DB dump **and** its
profile-assets snapshot into a fresh isolated verification target; check native
digests, FK cycles, exact decimals/JSON, generations, and the corresponding
release's status/probes. Compare with **backup-time** state, not post-backup
state. Capture any later business delta separately before replacing production;
the durable delta/replay acceptance belongs to Task18. An owner must approve
the data-loss window or verified replay and the production restore/write freeze.
Never mix a DB dump and assets from different receipts. Only after complete8 is
restored/probed may tooling activate the retained original8 release; after a9
restore use R0/ERP9 as appropriate. Keep the stable nine-aware tools installed.
Failed bootstrap itself uses the installer backups described above, without
switching application pointers. No live-host engine/grants/quota/native-tool or
restore acceptance is claimed by this documentation.

### ERP9 business settings

The ERP9 bundle includes `backend/erp-extensions/001_business_settings.sql`.
The private content migration command checks its checksum and installs the
VAT settings table only for the ERP writer after the deployment's paired
backup and schema verification. Existing settings survive retries. Stop on
incompatible columns and investigate before promotion. The prior ERP9 app
ignores this additive table. Leave it intact during application rollback.
Do not grant DDL to the runtime user. Verify the settings read with a
permitted admin account without changing VAT on production.
