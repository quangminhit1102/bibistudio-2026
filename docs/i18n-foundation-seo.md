# Temporary locale entry SEO (PR 1)

`seo-site.json` adds only `foundationLocales: {defaultLocale, locales}` from the
selected site's configuration. A snapshot without that field uses the exact
legacy resolver and fallback behavior; contact language metadata does not enable
locale entry. The pinned main snapshot fixture (`f629bf6`) excludes page-body and
new switcher-label keys, which remain in UI dictionaries, not the SEO protocol.
Removing `foundationLocales` from a newly generated snapshot must reproduce that
main fixture byte for byte. All existing snapshot fields and VI rendered HTML
are preserved.

Both `/api/seo/render?path=...` and LiteSpeed's original-public-URI transport use
the same adapter before the existing resolver. It strips one configured
nondefault locale prefix only for the existing public page shapes, validates
complete decoded segments, and preserves the raw query. Default-language,
unsupported, repeated, private and diagnostic prefixes do not become public
pages. Missing prefixed pages remain real 404 responses. Method handling and the
existing two-second query budget are unchanged. No Vite history fallback or
new rewrite is required.

This is **not localized SEO**: prefixed pages use the existing Vietnamese server
model, unprefixed canonical/structured-data URLs, and `noindex, follow` (also an
`X-Robots-Tag` header). They are absent from the unchanged sitemap. Server HTML
language remains Vietnamese; the browser sets HTML language from its committed
UI locale. Client route heads preserve unprefixed canonicals and the noindex
guard, including article not-found heads. UI translations can change while this
temporary search-engine guard stays in place; English is still disabled in the
switcher.

Default outage responses retain their original plain-shell bytes/status. A known
prefixed page's database-outage shell is noindex; prefixed private/unknown paths
remain 404 without reading content. If its HTML shell cannot be rendered safely,
the prefixed failure is 503 with the noindex response header, never an indexable
success.

PR 2 must remove the guard only after localized heads/HTML language, canonical
URLs, alternates, sitemap policy and blog exceptions have passing direct-entry
and CSR parity tests. PR 1 does not add English SQL, translate DB fields, enable
the switcher, or change `ops/`.
