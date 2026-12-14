# Private source, public updates

Development lives in private `germanilia/joint-bob`. Starting with `v2.249.0`,
installations check public `germanilia/joint-bob-releases` hourly when automatic
updates are enabled. Customers need no GitHub account, token, GitHub App, or
Homeserver service. Packages and their included application code are public;
the development repository and Git history remain private.

## Publishing

After the full test suite, the private repository's Release workflow publishes
its package, then copies the verified archive and checksum only to
`germanilia/joint-bob-releases`, using the `PUBLIC_RELEASE_TOKEN` Actions secret.

Nothing is published to `iliagerman/joint-bob`: every installation has migrated
(confirmed 2026-12-14), and no code, installer or release note points there. Retries verify
existing assets and repair partial uploads; different bytes are rejected.
Only CI holds publishing credentials. Public release tags point at the releases
repository's own `main`; no private source refs are copied. The package's
`.joint-bob-release` marker identifies its build commit.

## Existing installations

Every installation checks `germanilia/joint-bob-releases`; none is left on the old
`iliagerman/joint-bob` feed or the interim `v2.248.0` private feed. A machine that
somehow still runs one of those builds is reinstalled as described under
"Fresh installs and manual migration" below.

The public default ignores `github-update-token`, even if an old token expired.
Explicit `JOINT_BOB_RELEASE_API` overrides are not silently changed; remove a
private-feed override to use the new default. The `joint-bob update-token` CLI
remains compatible for installations deliberately using an explicit private feed.
No App or token broker is required, and the unused App/private key is not deployed
or distributed by this migration.

## Fresh installs and manual migration

Download the archive and adjacent checksum from:

https://github.com/germanilia/joint-bob-releases/releases/latest

Verify the checksum, extract the archive, and run `node package/bin/joint-bob.mjs install`.
Alternatively, the public repository's `install.sh` downloads and verifies the
latest package before invoking its transactional installer. The standalone
installer's explicit `JOINT_BOB_REF` option pins a published release tag such as
`v2.376.6` on `germanilia/joint-bob-releases`, together with its
`JOINT_BOB_ARCHIVE_SHA256`.

## Retiring the old feed

Do not make the old repository private until every intended installation has
migrated or has a manual recovery path. Its migration release must remain publicly
reachable for offline installations that have not returned yet. Stopping new
publications does not require those installations to have migrated: they can
still install the retained bridge and then update from the new feed.
`LEGACY_RELEASE_REPOSITORY` and `LEGACY_RELEASE_TOKEN` are no longer used by CI.
Change the old repository's visibility only with the owner's approval. The new
releases-only repository stays public permanently.
