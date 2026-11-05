# Working on Daybook

Daybook is a personal fork of [Calendar CE](https://github.com/sysoppl/Calendar-CE). These are the house rules for
changing it.

## Setting up

```sh
npm ci
npm run dev          # http://localhost:5173
```

`window.__calendarSeed()` in the dev server's console fills the calendar with sample data.

## Before a change goes out

```sh
npm run typecheck
npm test
npm run build
```

For Android changes also run `npm run android:sync` and `cd android && ./gradlew testDebugUnitTest`.

- Add tests for new behaviour; keep changes focused.
- Interface text: new keys go into `src/i18n/en.ts` and every other language file (the tests compare their keys).
  Daybook-only screens may use English directly.
- Dependencies: only with a licence compatible with the AGPL-3.0; run `npm run licenses` afterwards.
- Security: the Fastmail app password never goes into logs or to a browser, and the DAV relay's restrictions stay in
  place (see [SECURITY.md](SECURITY.md)).
- Screenshots in `docs/images/` come from `node scripts/screenshot.mjs` and the sample data, never a real calendar.

## Shipping

- **Web:** deploy to Tower as the README describes ("Deploying to Tower").
- **Android:** `npm version X.Y.Z --no-git-tag-version`, then `node scripts/daybook-publish.mjs --notes "…"`, then commit
  "Daybook X.Y.Z".

## Licence

Daybook stays under the [GNU Affero General Public License, version 3 only](LICENSE), like Calendar CE, and keeps its
credit to the original author.
