# Releasing

One command publishes a release. It does four things:

1. Builds the signed Android APK on the maintainer's PC and uploads it, with a signed `latest.json`, to `https://updates.ncbudd.org/daybook/`. The app's updater reads that.
2. Tags the commit `vX.Y.Z` and pushes the tag.
3. Creates the GitHub Release with the APK, `SHA256SUMS.txt` and notes.
4. The pushed tag starts the `Release image` workflow, which builds and pushes `ghcr.io/ncbudd/daybook`. It publishes only a `vX.Y.Z` tag on a commit of `main` (so push `main` before the tag, as below). Once the image is up, a second job, one release at a time, looks at the tags again and points `release`, `latest` and `X.Y` at it only when it is still the newest release.

The signing keys stay on the maintainer's PC. They are never in the repository or in CI.

## Before you start

- Node.js 24 (Capacitor's command line refuses older ones), JDK 21, the Android SDK with platform 37, and `android/keystore.properties` (git-ignored).
- The update signing key at `../daybook-keys/update-signing-key.pem` (or set `DAYBOOK_UPDATE_KEY`).
- The upload tool, wrangler, is logged in to Cloudflare. It is pinned in `scripts/publish-tools` and never fetched by `npx`, because this PC holds the signing keys: `npm ci --ignore-scripts --prefix scripts/publish-tools`, then `node scripts/publish-tools/node_modules/wrangler/bin/wrangler.js whoami` (or `login`). To update it, put a version that has been out for a week or more in `scripts/publish-tools/package.json` and run `npm install --ignore-scripts` there.
- `gh auth status` shows you logged in to GitHub.
- The tests pass: `npm run typecheck` and `npx vitest run`. The script also asks GitHub: it stops before building unless the commit is on `origin/main` and the `Tests` workflow passed for it.
- `https://updates.ncbudd.org/daybook/latest.json` can be reached. The script reads the published version there and stops unless the new one is higher; it also stops when there is no clear answer (only "404 not found" counts as a first release).

## Steps

1. Bump the version in `package.json` and in `package-lock.json` (two places: the top `version` and `packages[""].version`), and `DAYBOOK_VERSION` in `docker/example.env` (a test checks they match). The Android version code follows from it.
2. Regenerate the third-party notices, which carry the version (CI checks them): `npm run licenses`.
3. Commit it all, and push `main`:

   ```
   git commit -am "Daybook 1.0.22"
   git push origin main
   ```

4. Publish:

   ```
   node scripts/daybook-publish.mjs --notes "What changed, in a sentence or two."
   ```

   `--notes` is the text at the top of the release page. The script adds a "Changes" list from the commit subjects since the previous Daybook tag (a leading `Daybook:` or `Daybook X.Y.Z:` is removed, merge commits are skipped), the install steps and the APK's SHA-256.

Useful flags:

| Flag | What it does |
| --- | --- |
| `--dry-run` | Builds and signs, uploads nothing, creates no tag and no release. |
| `--no-build` | Uses the APK built last time, if it was built from the commit you are on (see below). |
| `--no-github` | Publishes to R2 only: no tag, no GitHub Release. |
| `--skip-ci-check` | Publishes although the `Tests` workflow has not passed (GitHub Actions is down, say). |
| `--github-only` | Runs only the tag, push and GitHub Release, using `out/Daybook-X.Y.Z.apk`, if it was built from the commit you are on. For retrying after a failure. |

Each build writes the commit and the APK's SHA-256 to `out/build.json`. `--no-build` and `--github-only` refuse to run unless both match the commit you are on and the APK on disk, and the build started without uncommitted changes (`--allow-dirty` lets those pass), so a tag never points at other code than the APK was made from.

## If a step fails

Every step can be run again.

- Failed before the R2 upload: fix it and run the same command.
- Failed after the upload (the tag, the push or `gh`): run `node scripts/daybook-publish.mjs --github-only --notes "..."`. An existing release gets its notes and files replaced. If you committed something since, go back to the commit of the build first (`git checkout <commit>`; the script names it).
- The script stops before building or uploading if tag `vX.Y.Z` already exists on another commit, here or on GitHub. Bump the version instead of moving the tag.

## Verify

- `https://updates.ncbudd.org/daybook/latest.json` shows the new `versionName`.
- The release page lists the APK and `SHA256SUMS.txt`, and is marked Latest.
- The `Release image` run on the Actions tab is green. Then:

  ```
  docker pull ghcr.io/ncbudd/daybook:vX.Y.Z
  docker buildx imagetools inspect ghcr.io/ncbudd/daybook:vX.Y.Z
  ```

  The second command should list `linux/amd64` and `linux/arm64`.
- Check the APK against the sums file: `sha256sum -c SHA256SUMS.txt` in the download folder.
- Open an older install of the app and run the in-app update.

If the image build fails, fix the cause and run the workflow again from the Actions tab (`Run workflow`, with the tag, for example `v1.0.22`). It builds the code at that tag. If the fix needs a code change, make a new release. A run for an older tag rebuilds `vX.Y.Z` only: `release` and `latest` stay on the newest release. If only the second job (`Move release, latest and X.Y`) failed, use "Re-run failed jobs".

## Roll back

- **Android:** a phone only installs a version newer than its own. To stop a bad release, publish a fixed one with a higher version. To pull it at once, upload the previous `latest.json` and APK to R2 again (`node scripts/publish-tools/node_modules/wrangler/bin/wrangler.js r2 object put airwave-updates/daybook/latest.json --file <old latest.json> --content-type application/json --cache-control no-cache --remote`; the APK takes `--content-type application/vnd.android.package-archive`). Phones that already updated keep the bad version until the fix is out.
- **Docker:** users go back with an earlier tag in `.env` (`DAYBOOK_VERSION=v1.0.30`, say), then `docker compose pull && docker compose up -d`. Never go back past `v1.0.29`: 1.0.28 and older rewrite `auth.json` without renewing its integrity check, and every newer version then refuses to sign in (503 `auth-integrity`) until `auth.json` is put back from a backup made before, or the login is made anew with `cli.mjs setup --force`. The better fix is a new release with the bad change reverted. To move `release` and `latest` back at once, run the `Release image` workflow for the older tag (`v1.0.29` or newer, as above) with **rollback** ticked; without it a rebuild of an older tag leaves them alone. They return to the newest release with its next run or the next release.
- **GitHub Release:** mark a bad one as a pre-release or delete it with `gh release delete vX.Y.Z`. Its tag stays: the repository's rules refuse to delete or move a `v*` tag, so a fix is always a new version.

## Going public

- In the repository's package settings, set the `daybook` package to public once. After that, `docker pull` needs no login.
- Turn on private vulnerability reporting (Settings, Code security), which `SECURITY.md` points to.
- Two rulesets are on (Settings, Rules, Rulesets): `main` cannot be deleted or force-pushed, and `v*` tags cannot be moved or deleted, by anyone. The release workflow also refuses a tag that is not on `main`.
