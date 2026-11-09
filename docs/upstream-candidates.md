# Upstream changes we could take

Checked 2026-11-09 against `upstream/main` (sysoppl/Calendar-CE, 1.15.0, e5bcf73).
We forked at 1.11.1 (5a143c3). Upstream rewrote its history, so nothing merges;
each item is a hand port (`git show <commit>` for the original).

## Status (2026-11-09)

Built in Daybook's own code (not merged): persistent notifications, the + button
setting, the zone-index fix, and widget options (days, tasks, places, calendars,
look, background, the +; tap a row to open its day). Upstream's four separate
widgets remain a "maybe later".

## Worth taking

| What | Upstream commits | Size | Notes |
|---|---|---|---|
| Persistent notifications: switch in the event/task editor, notification stays pinned until the item is done/deleted/moved/declined, comes back after swipe/restart/update, Done button on task notifications; browser uses requireInteraction | fb6a805, cb92598, 8aabe01, 8275be6, 42694cf | ~1,400 lines | Touches files we changed heavily (ReminderSyncWorker, ReminderNotifier, ReminderStore, reminders.ts, EventEditor, TaskEditor). Stored as `X-PATRYKPRO-PERSISTENT:TRUE`. Half a day+. |
| + button setting: new event, new task, or ask each time | 6d7a100 | ~180 lines | Settings > General. Our Fab.tsx differs; port by hand. Easy. |
| Zone-index regex without backtracking (`withoutZone()`) | fe4ebed | small | We still use `/%.*$/` in 3 places in server/davProxy.mjs. Low risk, 5 minutes. The readBody bound in the same commit we already have. |

## Maybe later

| What | Upstream commits | Size | Notes |
|---|---|---|---|
| Four home screen widgets (Agenda, Today, Month, Tasks), configurable, tap actions incl. Done | 063b449 | ~10,000 lines | Built on a snapshot sent from the WebView (src/lib/widgets.ts), sealed by the vault key. Would replace our AgendaWidget and its fixes (hidden/declined masking, shown calendars). |

## Skip

- One-file backup + device-only storage warnings (0ace194): for calendars kept only on the device; ours are on Fastmail.
- Rename to "Calendar CE" (62d4c08, 3159fd2), Sponsor button (14f5e3c, c3e24b1), CI/release pipeline (1440930, ce5b8ba, 9ff405c), docs/promo/CLA commits.
- SecretVault IV cleanup (6f23f11): code-clarity only, nothing was exposed.
- minimatch via rimraf 6.1.4 (b3dea5d): dev dependency only.

To re-check later: `git fetch upstream` then list `upstream/main` commits newer than e5bcf73.
