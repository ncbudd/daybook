<p align="center">
  <img src="public/icons/icon.svg" width="96" height="96" alt="Daybook icon: a dated page">
</p>

<h1 align="center">Daybook</h1>

<p align="center">
  A calm calendar and task list for <b>Fastmail</b>, on the web and Android.<br>
  Events, tasks and contacts live in Fastmail; Daybook is a faster, friendlier way to use them.
</p>

<p align="center">
  <a href="https://calendar.ncbudd.org"><b>calendar.ncbudd.org</b></a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-fits-together">How it fits together</a> ·
  <a href="#deploying-to-tower">Deploy</a> ·
  <a href="#android-app">Android</a> ·
  <a href="#development">Develop</a>
</p>

<p align="center">
  <img src="docs/images/week-hearth.png" width="100%" alt="Daybook's week view in the Hearth theme, with the task list open">
</p>

<p align="center">
  <img src="docs/images/mobile-week.png" width="24%" alt="Week view on a phone">
  <img src="docs/images/mobile-agenda-lamplight.png" width="24%" alt="Agenda on a phone in the dark Lamplight theme">
  <img src="docs/images/mobile-month.png" width="24%" alt="Month view on a phone">
  <img src="docs/images/mobile-task-card.png" width="24%" alt="A task's card on a phone, with snooze choices">
</p>

Daybook is a personal fork of [Calendar CE](https://github.com/sysoppl/Calendar-CE) by
[patryk.pro](https://patryk.pro), set up for one household's Fastmail account: a signed-in web app served from home,
an Android app that talks to Fastmail directly, and changes that wait safely on the device while offline. The
screenshots use sample data.

## Contents

- [Features](#features)
- [How it fits together](#how-it-fits-together)
- [Deploying to Tower](#deploying-to-tower)
- [Configuration](#configuration)
- [Android app](#android-app)
- [Development](#development)
- [Security](#security)
- [Credits and license](#credits-and-license)

## Features

**Calendar**
- Day, week, month, year and agenda views, and a custom 2–7 day view. Swipe between periods on a phone, with the next
  week already drawn under your finger
- Today's column fills in as the day goes by, up to the line that marks the time
- Drag to create, move and resize events; quick create in place, or the full editor for repeat rules, reminders,
  time zones, guests and more
- **Addresses that work**: the Where field suggests places from your contacts, past events and an address search
  (exact US house numbers and ZIP codes), and tapping an address opens the phone's maps app
- **Guests** suggested from your Fastmail contacts as you type
- **Task lists**: Today, Upcoming, Anytime and Done, a start (defer) date that keeps a task out of Today until its day,
  sorting, and Schedule on a task, which suggests free times today and tomorrow within your working hours
- **Birthdays** from your Fastmail contacts as a read-only calendar kept on the device (Settings, General); never
  written to Fastmail
- **Weather** (opt-in, off by default) under each day: Open-Meteo, asked through the Daybook server, never by the browser
- Invitations: accept them in Fastmail and they appear here; reply Yes / Maybe / No from an event
- `.ics` files and `webcal://` links open in Daybook (Android, and the installed web app): add an invitation to a
  calendar, or subscribe to a calendar in Fastmail so it reaches every device
- Holidays, read-only subscriptions (shown with a lock) and shared calendars from Fastmail

**Tasks**
- Tasks from Fastmail beside your events, in the calendar and in a task list
- Tap a task in the calendar for its card: mark it completed, edit it, or **snooze** it to later today, tomorrow, this
  weekend or next week
- Drag a task from the list onto an hour or a day (with a mouse)
- Completing a repeating task keeps the day done, crossed out, as the task moves on to its next date
- Completed tasks are listed newest first, folded away until you open them

**Phone**
- **Home-screen widget**: today and the week ahead, with a + for a new event
- **Morning summary**: one notification each morning (7:00 unless changed) with the day's events and the tasks due
- Reminders that fire on time with the app closed (exact alarms, restored after a reboot), with Snooze and Dismiss
- A read-only copy of your calendars in the phone's own calendar, for Android Auto and other apps
- Pull down to refresh everything, contacts included
- Updates itself from your own server (updates.ncbudd.org), with a dot on the menu while one is waiting

**Everywhere**
- **Offline first**: changes made without a connection wait in an outbox and are sent when you're back online. If an
  item changed elsewhere meanwhile, you choose: keep yours, keep the other, or keep both
- Three themes, Hearth (light), Pine and Lamplight (dark), with serif dates and headings
- Keyboard shortcuts for nearly everything (press `?`)
- The web app signs in with a password and an authenticator code. Your Fastmail password stays on the server and never
  reaches a browser

| | |
| --- | --- |
| <img src="docs/images/task-card.png" alt="A task's card with snooze choices"> | <img src="docs/images/event-popover.png" alt="An event's details"> |
| <img src="docs/images/week-lamplight.png" alt="Week view in the dark Lamplight theme"> | <img src="docs/images/month-evergreen.png" alt="Month view in the Pine theme"> |
| <img src="docs/images/quick-create.png" alt="Creating an event in place"> | <img src="docs/images/settings-appearance.png" alt="Appearance settings"> |

## How it fits together

```
   Browser ── HTTPS ──> Cloudflare tunnel ──> Tower: daybook container (Node server)
                                                 │  serves the web app
                                                 │  signs you in (password + authenticator code)
                                                 └─ relays CalDAV/CardDAV, adding the Fastmail
                                                    app password ──> caldav / carddav.fastmail.com

   Android app ────────────────────────────────────────────────────> caldav / carddav.fastmail.com
     (own Fastmail app password, stored encrypted on the phone; reminders, widget,
      morning summary and the phone-calendar copy run natively in the background)
```

- **Fastmail is the source of truth.** Calendars, tasks (VTODO) and contacts are plain CalDAV and CardDAV, so
  Fastmail's own apps, DAVx⁵ and any other client see the same data.
- **The web server** (`server/`) is a small Node server with no dependencies. It serves the built app and relays DAV
  requests for signed-in sessions to the Fastmail origins only. Address search goes through it too, so the browser
  talks to one host.
- **The Android app** is the same web app in a [Capacitor](https://capacitorjs.com/) shell, with native code for the
  network (no proxy needed), reminders, the widget, the morning summary, the phone-calendar copy and opening calendar
  files and links.

## Deploying to Tower

Tower runs Daybook as the Compose Manager project **daybook** from
[`deploy/unraid/compose.yaml`](deploy/unraid/compose.yaml) (with a `compose.override.yaml` beside it). The image is
built on Tower from the source in `/mnt/user/appdata/daybook/src`; the login and sessions live in
`/mnt/user/appdata/daybook/data`. Cloudflare's tunnel publishes it at `https://calendar.ncbudd.org`, and on the LAN it
answers at `http://192.168.1.22:8797`.

To deploy the current commit:

```sh
git archive HEAD -o daybook.tar
# Replace \\192.168.1.22\appdata\daybook\src with a fresh unpack of daybook.tar (unpacking over the old
# copy keeps files deleted since, which can break the build). Then on Tower:
cd /boot/config/plugins/compose.manager/projects/daybook
docker compose -p daybook -f compose.yaml -f compose.override.yaml up -d --build
```

First run only, in the container's console: `node server/daybook/cli.mjs setup` creates the login (password and
authenticator). The same tool has `set-password`, `reset-2fa`, `recovery-codes`, `revoke-sessions`, `unlock` and `status`.
Then sign in and save the Fastmail app password in **Settings → Account & storage**, or set it in the compose file.

The root [`docker-compose.yml`](docker-compose.yml) builds and runs the same container anywhere else
(`docker compose up -d --build`).

## Configuration

Every setting is an environment variable in the compose file; a change needs a restart, not a rebuild.
[`deploy/calendar.env.example`](deploy/calendar.env.example) explains each one in more detail and works as an
environment file for running without Docker (`npm ci && npm run build && npm start`, Node.js 24).

**Sign-in and Fastmail**

| Variable                        | Default                       | What it does                                                                                     |
| ------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `DAYBOOK_DATA_DIR`              | `/data`                       | Folder for the login, sessions and the sealed Fastmail app password. Mount a volume here         |
| `DAYBOOK_FASTMAIL_USERNAME`     | *(empty)*                     | Fastmail login, e.g. `you@example.com`                                                           |
| `DAYBOOK_FASTMAIL_APP_PASSWORD` | *(empty)*                     | Fastmail app password (calendars + contacts). One saved in Settings takes priority               |
| `DAYBOOK_DAV_ORIGIN`            | `https://caldav.fastmail.com` | The calendar origin the stored password is sent to                                               |
| `DAYBOOK_CARDDAV_ORIGIN`        | `https://carddav.fastmail.com` | The contacts origin the same password is sent to. No other origin ever gets it                  |
| `DAYBOOK_FEED_HOSTS`            | *(empty)*                     | Extra hosts calendar feeds may be read from, without credentials. Empty means Fastmail only; `*` means any public host, read only, and needs `CALENDAR_PROXY_OPEN=true` |
| `DAYBOOK_ENCRYPTION_KEY`        | *(secret.key in the data folder)* | 32-byte key (64 hex or base64) that seals the app password saved from Settings               |
| `DAYBOOK_PLACES_URL`            | `https://photon.komoot.io/api/` | Address search for the Where field (`off` switches it off)                                     |
| `DAYBOOK_WEATHER_URL`           | `https://api.open-meteo.com/v1/forecast` | Weather in the day headings (opt-in in Settings), asked through the server with coordinates rounded to two decimals; kept 3 hours (`off` switches it off) |
| `DAYBOOK_ADDRESS_URL`           | US Census `onelineaddress` geocoder | Exact US street addresses when a search starts with a house number (`off` switches it off) |
| `DAYBOOK_COOKIE_SECURE`         | `true`                        | `auto`: HTTPS-only cookie behind HTTPS, a plain one on http:// (LAN). `false`: always plain      |
| `DAYBOOK_TUNNEL_ONLY`           | `false`                       | `true`: only the reverse proxy is answered; direct visits (http:// on the LAN) go to `VITE_APP_URL` |
| `DAYBOOK_TRUSTED_DAYS`          | `30`                          | How long a trusted sign-in lasts, renewed while used                                             |
| `DAYBOOK_UNTRUSTED_HOURS`       | `2`                           | How long a "not my device" sign-in lasts; never renewed                                          |
| `DAYBOOK_SESSION_MAX_DAYS`      | `90`                          | Longest any sign-in lasts from when it was made, however often it is used; then sign in again    |
| `DAYBOOK_DISABLED`              | `false`                       | `true` removes the sign-in, leaving a plain DAV proxy (only on a network you trust)              |

**The app**

| Variable           | Default                 | What it does                                                                               |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------------------ |
| `VITE_APP_URL`     | `http://localhost:8787` | The public address. The proxy only answers requests for its host name, IPs and local names |
| `VITE_PRIVACY_URL` | *(empty)*               | Link to a privacy policy, shown in the app when set                                        |
| `VITE_TERMS_URL`   | *(empty)*               | Link to terms of service                                                                   |
| `VITE_CONTACT_URL` | *(empty)*               | A contact page or a `mailto:` address                                                      |

**The server and its DAV proxy**

| Variable                       | Default        | What it does                                                                                       |
| ------------------------------ | -------------- | -------------------------------------------------------------------------------------------------- |
| `CALENDAR_PROXY_ALLOW`         | *(empty)*      | Hosts the proxy may reach, comma separated. Tower: `caldav.fastmail.com,carddav.fastmail.com`      |
| `CALENDAR_PROXY_PRIVATE_HOSTS` | *(empty)*      | Dotted names of your own servers on a private network                                              |
| `CALENDAR_PROXY_ALLOW_PRIVATE` | `false`        | Let the proxy reach loopback/LAN addresses for every host                                          |
| `CALENDAR_PROXY_OPEN`          | `false`        | Let the proxy reach **any** public host while the lists are empty                                  |
| `CALENDAR_PROXY_ALLOW_HTTP`    | `false`        | Allow plain `http://` with a password to public addresses                                          |
| `CALENDAR_PROXY_DISABLED`      | `false`        | Turn the proxy off                                                                                 |
| `CALENDAR_PUBLIC_HOSTS`        | *(empty)*      | Extra host names this server is reached by                                                         |
| `CALENDAR_TRUST_PROXY`         | `0`            | Number of proxies in front adding the client address (`1` behind the Cloudflare tunnel)            |
| `CALENDAR_TRUSTED_PROXIES`     | (any)          | Addresses or CIDR ranges the proxy connects from; only they may set the client address (and, with `DAYBOOK_COOKIE_SECURE=auto`, say it was HTTPS). Keep it narrow: one fixed proxy address beats a Docker-wide range |
| `CALENDAR_PROXY_RATE` / `_BURST` / `_CLIENT_CONCURRENCY` / `_CONCURRENCY` | `600` / `300` / `6` / `32` | Request budget per client address  |
| `CALENDAR_PROXY_AUTH_FAILURES` | `20`           | Wrong-password answers one client may get in 10 minutes before it's slowed down                    |
| `CALENDAR_PROXY_LOG`           | `true`         | One log line per relayed request (client, method, host, status; never paths or credentials)        |
| `CALENDAR_HSTS`                | 2 years        | `Strict-Transport-Security` value; `off` removes it                                                |
| `PORT` / `HOST`                | `8787` / `0.0.0.0` | Where the server listens                                                                       |

## Android app

The application id is `org.ncbudd.daybook`. You need JDK 21 and the Android SDK (Android Studio brings both).

```sh
npm ci
npm run android:sync              # builds the web bundle and copies it into android/
cd android && ./gradlew testDebugUnitTest
```

**Releasing an update** (the app checks updates.ncbudd.org, a Cloudflare R2 bucket):

```sh
npm version 1.0.13 --no-git-tag-version
node scripts/daybook-publish.mjs --notes "What changed"    # builds, signs and uploads the APK and latest.json
git commit -am "Daybook 1.0.13"
```

`--dry-run` builds the signed APK into `out/` without uploading, for installing over `adb install -r`. The release
keystore is read from the environment (`ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
`ANDROID_KEY_PASSWORD`) or a git-ignored `android/keystore.properties`. The Java package is still
`pl.patrykpro.calendar` from upstream; only the application id changed.

**Contacts on the phone** come from Fastmail through [DAVx⁵](https://www.davx5.com/) (address book only; Daybook
handles the calendars), so the phone's Contacts app, caller ID and Daybook's suggestions all read the same contacts.

## Development

```sh
npm ci
npm run dev          # http://localhost:5173, with the DAV proxy built in
npm run typecheck
npm test             # Vitest; the Android unit tests run with gradlew
npm run build        # production bundle in dist/
```

`window.__calendarSeed()` in the dev server's console fills the calendar with sample data, and
`node scripts/screenshot.mjs http://localhost:5173` retakes the screenshots in `docs/images/` from it.

| Path                 | What's inside                                                                    |
| -------------------- | -------------------------------------------------------------------------------- |
| `src/`               | The React app (TypeScript, Zustand, Tailwind CSS)                                |
| `src/daybook/`       | Daybook's own features: sign-in, outbox, contacts and places, task card, widgets' agenda, incoming files and links, updates |
| `src/lib/dav/`       | The CalDAV client                                                                |
| `src/lib/ical/`      | iCalendar parsing, recurrence and time zones                                     |
| `server/`            | The Node server and DAV proxy; `server/daybook/` is the sign-in and Fastmail relay |
| `android/`           | The Android shell: native DAV client, reminders, widget, morning summary, phone-calendar copy |
| `deploy/`            | Tower's compose files and the example environment                                |
| `docs/mockups/`      | Design mockups (Minimal Phone 2 layout)                                          |
| `scripts/`           | Build, publish, icon and screenshot tools, end-to-end checks                     |

New interface text goes into `src/i18n/en.ts` and the other languages (a test checks they all have the same keys);
Daybook-only screens are written in English directly. New dependencies need a licence compatible with the AGPL-3.0;
`npm run licenses` updates `public/THIRD-PARTY-NOTICES.txt`.

## Security

- The Fastmail app password is sealed on the server and only ever sent to the two Fastmail origins. The browser holds a
  session cookie (HttpOnly) and never a Fastmail password.
- Sign-in needs a password and an authenticator code; recovery codes and session revocation are in the CLI.
  Wrong sign-ins lock out the address they come from. Wrong codes typed with the *right* password also count for the
  whole account, from any address: after 5, one-time codes stop being accepted for a while (15 minutes, doubling up to
  a day), and the log says the password may be known. Recovery codes still work then; `cli.mjs unlock` ends the lock,
  `set-password` changes the password. Addresses that signed in before keep their own place in the sign-in line, so a
  flood of strangers can't keep the owner out.
- The DAV proxy relays signed-in requests only, to an allow-list of hosts, drops any credentials a browser sends, and
  refuses private and loopback addresses. The server sends a strict Content-Security-Policy and asks search engines not
  to index it.
- On Android the app password is stored encrypted with a key that can't be exported, and the background refresh keeps
  its copy and the reminder texts in a store sealed by the Android keystore.

See [SECURITY.md](SECURITY.md) for how to report a problem.

## Credits and license

Daybook is a modified version of **[Calendar CE](https://github.com/sysoppl/Calendar-CE)**, copyright © 2026
[patryk.pro](https://patryk.pro). The changes are copyright © 2026 Ncbudd. Both are free software under the
[GNU Affero General Public License, version 3 only](LICENSE) (AGPL-3.0-only), without any warranty. Anyone who uses
the app over a network can get its source: **Settings → About → Source code** points at the release it was built
from. Third-party components keep their own licences, listed in
[`public/THIRD-PARTY-NOTICES.txt`](public/THIRD-PARTY-NOTICES.txt).

The names *patryk.pro*, *Calendar CE* and *E2EE Calendar* belong to their author; Daybook uses its own name and icon.
Fastmail, Android and other product names belong to their owners and only name the services Daybook works with.
