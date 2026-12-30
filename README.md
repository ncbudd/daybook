<p align="center">
  <img src="public/icons/icon.svg" width="96" height="96" alt="Daybook icon: a dated page">
</p>

<h1 align="center">Daybook</h1>

<p align="center">
  A calm calendar and task list for <b>Fastmail</b>, on the web and Android.<br>
  Your events, tasks and contacts stay in Fastmail. Daybook is a faster, friendlier way to use them.
</p>

<p align="center">
  <a href="https://github.com/ncbudd/daybook/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ncbudd/daybook"></a>
  <a href="https://github.com/ncbudd/daybook/pkgs/container/daybook"><img alt="Container image on ghcr.io" src="https://img.shields.io/badge/ghcr.io-ncbudd%2Fdaybook-blue?logo=docker&logoColor=white"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/ncbudd/daybook/actions/workflows/test.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/ncbudd/daybook/test.yml?branch=main&label=tests"></a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#install">Install</a> ·
  <a href="#android-app">Android</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="#development">Development</a> ·
  <a href="#security">Security</a>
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

Daybook is a self-hosted web app and an Android app for one Fastmail account. The web app is served by a small Node
server that you run yourself. The Android app talks to Fastmail directly. Changes made offline wait safely on the
device. The screenshots use sample data.

Daybook is a modified version of [Calendar CE](https://github.com/sysoppl/Calendar-CE) by
[patryk.pro](https://patryk.pro). See [Credits and license](#credits-and-license).

## Features

**Calendar**
- Day, week, month, year and agenda views, and a custom 2 to 7 day view. Swipe between periods on a phone.
- Drag to create, move and resize events. Quick create in place, or the full editor for repeat rules, reminders, time
  zones and guests.
- Quick add: one line such as `Piano every tue and thu 5pm until june #family` becomes an event, or a task, with a
  preview before you save.
- Tags on events and tasks, with suggestions; tap a tag to find everything that has it.
- A clean print view of the day, week, month, year or agenda.
- Suggestions as you type: places from your contacts, past events and an address search; guests from your Fastmail
  contacts. Tapping an address opens the phone's maps app.
- Birthdays from your contacts, as a read-only calendar kept on the device.
- Optional weather under each day, asked through your server (off by default).
- Invitations: reply Yes, Maybe or No from an event. `.ics` files and `webcal://` links open in Daybook.
- Holidays, read-only subscriptions and shared calendars from Fastmail.

**Tasks**
- Fastmail tasks beside your events, and in a task list: Today, Upcoming, Anytime and Done.
- A start date keeps a task out of Today until its day. Schedule suggests free times within your working hours.
- Move all overdue tasks to today or tomorrow at once.
- A task's card lets you complete, edit or snooze it. Repeating tasks move on to their next date.

**Android**
- Home-screen widget with today and the week ahead: a tap opens the event or task. In the phone's own colors, if you like.
- A morning summary notification, and reminders that fire on time with the app closed, with Snooze and Dismiss.
- A read-only copy of your calendars in the phone's own calendar, for Android Auto and other apps.
- Updates itself from Daybook's update feed, signed with its key.

**Everywhere**
- Offline first: changes wait in an outbox and are sent when you are back online. If an item changed elsewhere, you
  keep yours, keep the other, or keep both.
- Three themes (Hearth, Pine and Lamplight) and keyboard shortcuts for nearly everything (press `?`).
- A layout of its own for a small phone with a keyboard and a near-square screen (Minimal Phone 2): more calendar, and keys to go through events and tasks.
- The web app signs in with a password and an authenticator code. Your Fastmail password stays on the server and never
  reaches a browser.

| | |
| --- | --- |
| <img src="docs/images/task-card.png" alt="A task's card with snooze choices"> | <img src="docs/images/event-popover.png" alt="An event's details"> |
| <img src="docs/images/week-lamplight.png" alt="Week view in the dark Lamplight theme"> | <img src="docs/images/month-evergreen.png" alt="Month view in the Pine theme"> |
| <img src="docs/images/quick-create.png" alt="Creating an event in place"> | <img src="docs/images/settings-appearance.png" alt="Appearance settings"> |

## How it fits together

```
   Browser ── HTTPS ──> your reverse proxy ──> Daybook container (Node server)
                                                 │  serves the web app
                                                 │  signs you in (password + authenticator code)
                                                 └─ relays CalDAV/CardDAV, adding the Fastmail
                                                    app password ──> caldav / carddav.fastmail.com

   Android app ────────────────────────────────────────────────────> caldav / carddav.fastmail.com
     (own Fastmail app password, stored encrypted on the phone)
```

Fastmail is the source of truth. Calendars, tasks and contacts are plain CalDAV and CardDAV, so Fastmail's own apps
and any other client see the same data. The server has no dependencies. It relays DAV requests for signed-in sessions
to the Fastmail origins only. The Android app is the same web app in a [Capacitor](https://capacitorjs.com/) shell,
with native code for networking, reminders, the widget and the phone-calendar copy.

## Install

You need Docker with the Compose plugin, a Fastmail account with an app password, and a reverse proxy that gives the
app an https address.

```sh
mkdir daybook && cd daybook
curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/ncbudd/daybook/main/docker/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/ncbudd/daybook/main/docker/example.env
# edit .env: set VITE_APP_URL and your Fastmail user name and app password, then: chmod 600 .env
docker compose up -d
docker compose exec daybook node server/daybook/cli.mjs setup    # creates your login
```

Then point your reverse proxy at `127.0.0.1:8787` and open your address. The full steps, with a Caddy example, backups
and building from source, are in [docs/install.md](docs/install.md). To match a release exactly, replace `main` in the
links with its tag, such as `v1.0.22`.

An example for Unraid's Compose Manager is in [deploy/unraid/](deploy/unraid/).

## Android app

1. Download `Daybook-X.Y.Z.apk` from the [latest release](https://github.com/ncbudd/daybook/releases/latest).
2. Open it and allow installing from that source when Android asks.
3. Open Daybook and add your calendar account.

After that, the app finds new versions itself (a dot appears on the menu) and installs only updates signed with
Daybook's key. The [install guide](docs/install.md#android) has the details, including checking the download against
`SHA256SUMS.txt`.

## Updating

Put the new tag from the [releases page](https://github.com/ncbudd/daybook/releases) in `.env`
(`DAYBOOK_VERSION=v1.0.29`, say), then:

```sh
docker compose pull && docker compose up -d
```

Your data lives in the `/data` volume and stays. Nothing is updated until you change `DAYBOOK_VERSION`.

## Configuration

Every setting is an environment variable, and a change needs a restart, not a rebuild. All of them are explained in
[docs/configuration.md](docs/configuration.md). [`deploy/calendar.env.example`](deploy/calendar.env.example) is a
ready-made environment file for running without Docker (`npm ci && npm run build && npm start`, Node.js 24).

## Development

```sh
npm ci
npm run dev          # http://localhost:5173, with the DAV proxy built in
npm run typecheck
npm test             # Vitest
npm run build        # production bundle in dist/
```

`window.__calendarSeed()` in the dev server's console fills the calendar with sample data, and
`node scripts/screenshot.mjs http://localhost:5173` retakes the screenshots in `docs/images/` from it.

For Android you need Node.js 24, JDK 21 and the Android SDK with platform 37 (Android Studio brings the last two).
The app runs on Android 8 and newer:

```sh
npm run android:sync              # builds the web bundle and copies it into android/
cd android && ./gradlew testDebugUnitTest
```

| Path          | What's inside                                                            |
| ------------- | ------------------------------------------------------------------------ |
| `src/`        | The React app (TypeScript, Zustand, Tailwind CSS); `src/daybook/` holds Daybook's own features |
| `server/`     | The Node server and DAV proxy; `server/daybook/` is the sign-in and Fastmail relay |
| `android/`    | The Android shell: native DAV client, reminders, widget, phone-calendar copy |
| `docker/`     | The compose file and example settings for running a release              |
| `deploy/`     | An Unraid example and an environment file for running without Docker     |
| `scripts/`    | Build, publish, icon and screenshot tools                                |

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. New interface text goes into `src/i18n/en.ts`
and the other languages. New dependencies need a licence compatible with the AGPL-3.0; `npm run licenses` updates
`public/THIRD-PARTY-NOTICES.txt`.

## Releasing

One command builds and signs the APK, tags the commit, creates the GitHub Release and starts the image build. The
steps are in [docs/RELEASING.md](docs/RELEASING.md).

## Security

The Fastmail app password is sealed on the server and sent only to the Fastmail origins. Browsers hold a session
cookie, never a Fastmail password. Sign-in needs a password and an authenticator code, and the DAV relay serves
signed-in requests only, to an allow-list of hosts. To report a problem, read [SECURITY.md](SECURITY.md). Please do
not open a public issue for it.

## Credits and license

Daybook is a modified version of **[Calendar CE](https://github.com/sysoppl/Calendar-CE)**, copyright (c) 2026
[patryk.pro](https://patryk.pro). The changes are copyright (c) 2026 Ncbudd. Both are free software under the
[GNU Affero General Public License, version 3 only](LICENSE) (AGPL-3.0-only), without any warranty. Anyone who uses
the app over a network can get its source: **Settings, About, Source code** points at the release it was built from.
Third-party components keep their own licences, listed in
[`public/THIRD-PARTY-NOTICES.txt`](public/THIRD-PARTY-NOTICES.txt).

Fastmail, Android and other product names belong to their owners and only name the services Daybook works with.
