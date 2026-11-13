# Working on Daybook

Daybook is maintained by a single person. Bug reports and suggestions are welcome as issues on
[github.com/ncbudd/daybook](https://github.com/ncbudd/daybook). Changes are accepted when they fit what the app is for;
open an issue first for anything larger than a small fix, so that work is not wasted.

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
- Interface text is English. New texts go into `src/i18n/en.ts` (or one of the `*.en.ts` files beside it); the tests
  check that every key is used and defined.
- Dependencies: only with a licence compatible with the AGPL-3.0; run `npm run licenses` afterwards.
- Security: the Fastmail app password never goes into logs or to a browser, and the DAV relay's restrictions stay in
  place (see [SECURITY.md](SECURITY.md)).
- Stored data keeps working: storage names (`calendar.*` in localStorage, the IndexedDB databases) and the iCalendar
  properties written into events (`X-DAYBOOK-*`) are not renamed without a migration that reads the old form.
- Screenshots in `docs/images/` come from `node scripts/screenshot.mjs` and the sample data, never a real calendar.

## Shipping

Follow [docs/RELEASING.md](docs/RELEASING.md): bump the version, regenerate the notices (`npm run licenses`), commit
and push, then run `node scripts/daybook-publish.mjs --notes "…"`. That publishes the APK, tags that commit and creates
the GitHub Release; the tag builds the Docker image.

## Licence

Daybook is under the [GNU Affero General Public License, version 3 only](LICENSE). A contribution is accepted under the
same licence.

## Credits

Daybook is based on Calendar CE by patryk.pro, which is also under the AGPL-3.0, and keeps its credit (see About in the
app and `public/THIRD-PARTY-NOTICES.txt`).
