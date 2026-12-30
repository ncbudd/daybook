package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

import org.ncbudd.daybook.R;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Hourly background refresh: downloads upcoming events and tasks from every
 * visible CalDAV calendar and reschedules their reminders, so reminders work even
 * when the app is not opened and for events created on other devices.
 */
public class ReminderSyncWorker extends Worker {
    /** Daybook: X-DAYBOOK-PERSISTENT, as src/lib/persistent.ts. */
    static final String PERSISTENT = "X-DAYBOOK-PERSISTENT";
    /** Daybook: X-DAYBOOK-TRAVEL, an event's travel time in minutes, as src/lib/travel.ts. */
    static final String TRAVEL = "X-DAYBOOK-TRAVEL";
    /** Daybook: X-DAYBOOK-HIDDEN, as src/lib/hidden.ts. */
    static final String HIDDEN = "X-DAYBOOK-HIDDEN";
    // The names earlier versions wrote into calendars. Still read (the new name wins when both are
    // present); never written.
    static final String LEGACY_PERSISTENT = "X-PATRYKPRO-PERSISTENT";
    static final String LEGACY_TRAVEL = "X-PATRYKPRO-TRAVEL";
    static final String LEGACY_HIDDEN = "X-PATRYKPRO-HIDDEN";
    /** The longest travel time taken (src/lib/travel.ts, MAX_TRAVEL_MINUTES). */
    static final int MAX_TRAVEL_MINUTES = 720;
    /** The "Leave now" title when no resource is at hand (tests): R.string.reminder_leave_now, as the app's travel.leaveNow. */
    static final String LEAVE_NOW_DEFAULT = "Leave now: %1$s";
    private static final String TAG = "CalendarReminders";
    /** The Java package of the builds before the rename; only used to find their stale work. */
    private static final String OLD_PACKAGE = "pl." + "patrykpro" + ".calendar";
    /** The hourly job of the oldest versions; only cancelled. */
    private static final String PERIODIC = "calendar-reminder-sync";
    /** The 30-minute job of the builds before the package rename: its work row names a class that no longer exists, so it is cancelled and replaced. */
    private static final String PERIODIC_30_OLD = "calendar-reminder-sync-30m";
    /** The one-off refresh of those builds; cancelled for the same reason. */
    private static final String ONCE_OLD = "calendar-reminder-sync-now";
    /** The 30-minute job. Its own name, so that an older one is replaced once and this one is then kept (KEEP) instead of restarted at every app start. */
    private static final String PERIODIC_30 = "daybook-reminder-sync-30m";
    private static final String ONCE = "daybook-reminder-sync-now";
    private static final String WORKER_PREFS = "daybook_worker";
    private static final String KEY_CLEANED_VERSION = "legacy_work_cleaned_version";
    /** More reminders than this for one calendar within the horizon is not a real calendar; the rest is ignored. */
    static final int MAX_REMINDERS = 5000;
    /**
     * VALARMs read per event or task. A real one has a handful; a hostile one
     * with thousands would otherwise fill the calendar's whole allowance.
     */
    static final int MAX_ALARMS_PER_ITEM = 50;
    /** Longest UID taken. Real ones are far shorter; a longer one is a hostile event and is skipped. */
    static final int MAX_UID = 1024;
    /**
     * Notifications one event or task may set off, as in the app
     * (src/lib/reminders.ts, MAX_ALARMS_PER_ITEM): its distinct reminder
     * offsets nearest its time. Anyone can put an item into a calendar the user
     * shows, and its VALARMs would otherwise each be a notification in the app's name.
     */
    static final int MAX_NOTIFICATIONS_PER_ITEM = 5;
    /** Longer titles and places are not shown in a notification (src/lib/reminders.ts, MAX_REMINDER_TEXT). */
    static final int MAX_REMINDER_TEXT = 200;

    public ReminderSyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    /** A {@code pending} flag older than this is taken as left behind by a page that stopped before its outbox emptied. */
    static final long PENDING_MAX_AGE_MS = 10L * 60000L;

    /**
     * Whether the app's "changes of this calendar wait to be sent" flag still holds: the app stamps the
     * configuration with when it set the flag ({@code pendingSince}); a flag without a stamp, or older than
     * {@link #PENDING_MAX_AGE_MS}, is stale and the calendar is refreshed (so a task done on the server clears its notification).
     */
    static boolean pendingBlocks(JSONObject cal, long now) {
        if (!cal.optBoolean("pending", false)) return false;
        long since = cal.optLong("pendingSince", 0);
        return since > 0 && now - since < PENDING_MAX_AGE_MS;
    }

    /**
     * The UIDs of the calendar's items with changes the app has not sent yet. However long they wait (the
     * page that sends them may be gone), the server's version of these items is the older one.
     */
    static Set<String> waitingUids(JSONObject cal) {
        Set<String> out = new HashSet<>();
        JSONArray uids = cal.optJSONArray("waiting");
        for (int i = 0; uids != null && i < uids.length(); i++) if (!uids.optString(i).isEmpty()) out.add(uids.optString(i));
        return out;
    }

    /** Whether the one-time cancellation of older builds' jobs still needs to run for {@code installedVersion}. */
    static boolean needsLegacyWorkCleanup(long cleanedVersion, long installedVersion) {
        return installedVersion <= 0 || cleanedVersion != installedVersion;
    }

    public static void ensurePeriodic(Context context) {
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        // Daybook: every 30 minutes (was hourly), so the phone calendar copy Android Auto reads stays fresh.
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(ReminderSyncWorker.class, 30, TimeUnit.MINUTES, 10, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build();
        WorkManager work = WorkManager.getInstance(context);
        long version = RefreshMarks.appVersion(context);
        SharedPreferences prefs = context.getApplicationContext().getSharedPreferences(WORKER_PREFS, Context.MODE_PRIVATE);
        // Once per version: at every app start it cost five writes to WorkManager's database.
        if (needsLegacyWorkCleanup(prefs.getLong(KEY_CLEANED_VERSION, -1L), version)) {
            work.cancelUniqueWork(PERIODIC);
            work.cancelUniqueWork(PERIODIC_30_OLD);
            work.cancelUniqueWork(ONCE_OLD);
            // WorkManager tags every job with its worker's class name: whatever the builds before the package
            // rename still have queued (a refresh, a task Done) names a class that is gone and could only fail.
            work.cancelAllWorkByTag(OLD_PACKAGE + ".reminders.ReminderSyncWorker");
            work.cancelAllWorkByTag(OLD_PACKAGE + ".reminders.TaskDoneWorker");
            if (version > 0) prefs.edit().putLong(KEY_CLEANED_VERSION, version).apply();
        }
        // KEEP: UPDATE restarted the 30-minute timer at every app start, so someone opening the app often rarely got a background run.
        work.enqueueUniquePeriodicWork(PERIODIC_30, ExistingPeriodicWorkPolicy.KEEP, request);
    }

    /** A refresh as soon as there is network. One already waiting or running is replaced: the app asks after a change. */
    public static void runOnce(Context context) {
        runOnce(context, ExistingWorkPolicy.REPLACE);
    }

    /** As {@link #runOnce(Context)}, but a refresh already waiting or running is left to do the job. */
    public static void runOnceUnlessPending(Context context) {
        runOnce(context, ExistingWorkPolicy.KEEP);
    }

    private static void runOnce(Context context, ExistingWorkPolicy policy) {
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(ReminderSyncWorker.class).setConstraints(constraints).build();
        WorkManager.getInstance(context).enqueueUniqueWork(ONCE, policy, request);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        ReminderStore store = ReminderStore.get(context);
        JSONObject config;
        long began = System.currentTimeMillis();
        try {
            config = store.getConfig();
        } catch (VaultException e) {
            // Without the configuration nothing can be refreshed. The alarms that are set stay.
            store.recordWorkerRun(context.getString(R.string.reminder_sync_storage));
            return Result.retry();
        }
        // Daybook: the copy in Android's calendar runs whether or not reminders do.
        boolean phoneCalendar = config.optBoolean("phoneCalendar", false);
        if (!phoneCalendar) {
            // Daybook: a copy run that was under way when the copy was turned off may have written
            // after the removal; that is taken away here (a preference read once it is known empty).
            try {
                PhoneCalendarMirror.removeAllIfPresent(context);
            } catch (RuntimeException e) {
                Log.w(TAG, "Removing the phone calendar copy failed: " + e.getClass().getSimpleName());
            }
        }
        // Daybook: the home-screen widget is kept fresh even with reminders off.
        boolean widgets = AgendaWidgetProvider.hasWidgets(context);
        if (!store.isEnabled() && !phoneCalendar && !widgets) {
            ReminderScheduler.rescheduleAll(context);
            return Result.success();
        }

        long now = System.currentTimeMillis();
        long horizon = config.optInt("horizonDays", 45) * 86400000L;
        // While reminders are switched off in the app it sends calendars only for the phone calendar copy.
        boolean remindersOn = store.isEnabled() && config.optBoolean("enabled", true);
        JSONArray calendars = remindersOn || widgets ? config.optJSONArray("calendars") : null;
        String untitled = context.getString(R.string.reminder_no_title);
        String hiddenTitle = context.getString(R.string.reminder_hidden_title);
        String leaveNow = context.getString(R.string.reminder_leave_now);
        List<String> errors = new ArrayList<>();
        List<String> log = new ArrayList<>();
        int refreshed = 0;
        RefreshMarks marks = RefreshMarks.open(context);
        // One question per calendar for the reminders and the phone calendar copy together.
        CalendarSources sources = cacheState(CalDavFetcher::new);

        if (calendars != null) {
            String failed = context.getString(R.string.reminder_sync_calendar_failed);
            // Daybook: the same download also brings the home-screen widget and the morning summary up to date.
            Map<String, List<AgendaStore.Item>> agenda = new HashMap<>();
            Map<String, StandingFindings> standing = new HashMap<>();
            refreshed += refreshCalDav(remindersOn ? store : null, calendars, sources, now, horizon, untitled, hiddenTitle, failed, this::isStopped, errors, log, agenda, standing, leaveNow, marks);
            for (String line : log) Log.w(TAG, line);
            boolean dealt = true;
            // Daybook: persistent notifications whose items the server shows dealt with go.
            if (!standing.isEmpty()) {
                try {
                    ReminderNotifier.cancelDealtWith(context, StandingStore.get(context).removeWhere(r -> dealtWith(standing, r)));
                } catch (VaultException e) {
                    // They stay until the next refresh or the app; so that refresh must not take these calendars for unchanged.
                    dealt = false;
                }
                ReminderNotifier.cancelCompletedTasks(context, standing);
            }
            if (!agenda.isEmpty()) {
                Map<String, Set<String>> waiting = new HashMap<>();
                for (Map.Entry<String, StandingFindings> e : standing.entrySet()) waiting.put(e.getKey(), e.getValue().waiting);
                AgendaStore.replaceCalendars(context, agenda, waiting, now);
            }
            if (dealt) marks.commit();
            else marks.discard();
            if (remindersOn) try {
                refreshSummary(store, config, now, began);
            } catch (VaultException e) {
                // The summaries already set stay.
            }
        }
        // Reminders first: they never wait on (or fail with) the phone calendar copy.
        ReminderScheduler.rescheduleAll(context);
        if (phoneCalendar && !isStopped()) {
            try {
                int copied = PhoneCalendarMirror.run(context, config.optJSONArray("calendars"), sources, this::isStopped, errors, hiddenTitle, marks);
                Log.i(TAG, "Phone calendar copy: " + copied + " instances");
                if (copied > 0) refreshed++;
            } catch (RuntimeException e) {
                // A permission taken back, or a ROM's calendar provider that fails: the rest of the run stands.
                String message = e.getMessage();
                errors.add("Phone calendar: " + (message != null && !message.isEmpty() ? message : "copy failed"));
                Log.w(TAG, "Phone calendar copy failed: " + e.getClass().getSimpleName());
            }
        }

        // Stopped (replaced by a newer run, or out of time): what was fetched is in place, the record is left to a whole run.
        if (isStopped()) return Result.retry();
        store.recordWorkerRun(errors.isEmpty() ? null : String.join("\n", errors));
        Log.i(TAG, "Background reminder refresh: " + refreshed + " refreshed, " + errors.size() + " errors");
        return errors.isEmpty() || refreshed > 0 ? Result.success() : Result.retry();
    }

    /** Daybook: the coming morning summaries, unless the app set them (another time, or none) after {@code since}, when {@code config} was read. */
    static void refreshSummary(ReminderStore store, JSONObject config, long now, long since) throws VaultException {
        JSONObject summary = config.optJSONObject("summary");
        List<Reminder> items = MorningSummary.reminders(summary != null && summary.optBoolean("enabled"), summary == null ? 420 : summary.optInt("minutes", 420), now);
        store.replaceSet(MorningSummary.SET, items, "worker", Collections.emptySet(), since);
    }

    /** Where the refresh gets the data of a CalDAV calendar from: the network in the app, a stand-in in tests. */
    interface CalendarSource {
        List<String> events(String calendarUrl, long from, long to) throws IOException;

        List<String> tasks(String calendarUrl) throws IOException;

        /** Daybook: the server's mark of the calendar's state, another one after every change in it; null when it gives none. */
        default String state(String calendarUrl) throws IOException {
            return null;
        }
    }

    interface CalendarSources {
        CalendarSource open(String username, String password);
    }

    /**
     * Daybook: {@code sources}, asking each calendar for its {@link CalendarSource#state} once. The first answer stands
     * for the whole run: it is from before every download, so a change in between is noticed the next time.
     */
    static CalendarSources cacheState(CalendarSources sources) {
        Map<List<String>, String> known = new HashMap<>();
        return (username, password) -> {
            CalendarSource inner = sources.open(username, password);
            String user = username == null ? "" : username;
            return new CalendarSource() {
                @Override
                public List<String> events(String calendarUrl, long from, long to) throws IOException {
                    return inner.events(calendarUrl, from, to);
                }

                @Override
                public List<String> tasks(String calendarUrl) throws IOException {
                    return inner.tasks(calendarUrl);
                }

                @Override
                public String state(String calendarUrl) throws IOException {
                    List<String> key = Arrays.asList(user, calendarUrl);
                    if (!known.containsKey(key)) known.put(key, inner.state(calendarUrl));
                    return known.get(key);
                }
            };
        };
    }

    /**
     * Refreshes the reminder set of every visible CalDAV calendar in the
     * configuration. A calendar that fails costs only its own set: what went
     * wrong goes to {@code errors} (for the settings screen, which only the
     * user reads) and to {@code log} (the kind of failure and nothing that
     * names a calendar), and the next calendar is tried.
     *
     * @return how many calendars were refreshed
     */
    static int refreshCalDav(ReminderStore store, JSONArray calendars, CalendarSources sources, long now, long horizon,
                             String untitled, String hiddenTitle, String failed, BooleanSupplier stopped, List<String> errors, List<String> log) {
        return refreshCalDav(store, calendars, sources, now, horizon, untitled, hiddenTitle, failed, stopped, errors, log, null);
    }

    /**
     * As above; Daybook: with {@code agenda}, each calendar the app shows
     * that was refreshed also puts its items of the coming days there
     * (AgendaStore), under its key. A null {@code store} refreshes only the
     * agenda (reminders are off). A calendar the app marks {@code pending}
     * (changes of it wait in its outbox) keeps what the app set: the server
     * does not have those changes yet.
     */
    static int refreshCalDav(ReminderStore store, JSONArray calendars, CalendarSources sources, long now, long horizon,
                             String untitled, String hiddenTitle, String failed, BooleanSupplier stopped, List<String> errors, List<String> log,
                             Map<String, List<AgendaStore.Item>> agenda) {
        return refreshCalDav(store, calendars, sources, now, horizon, untitled, hiddenTitle, failed, stopped, errors, log, agenda, null);
    }

    /**
     * Daybook: what a refresh read about the items of persistent notifications,
     * per calendar. Only what the server shows counts: an event out of the
     * fetched range says nothing, so only an event that is there and no longer
     * persistent (or cancelled, or declined) is dealt with. The task listing is
     * every open task, so a task not in it, or due at another time, is.
     */
    static final class StandingFindings {
        final Set<String> eventsSeen = new HashSet<>();
        final Set<String> eventsOutstanding = new HashSet<>();
        final Set<String> tasksOutstanding = new HashSet<>();
        /** Daybook: all open tasks (persistent or not), by token, for cancelling non-persistent task notices. */
        final Set<String> openTasks = new HashSet<>();
        /** Daybook: open tasks whose DUE has an unresolved TZID (kept so background sync does not falsely cancel them). */
        final Set<String> unresolvedOpenTaskUids = new HashSet<>();
        /** Daybook: items with changes not sent yet: the server's word on them does not count. */
        final Set<String> waiting = new HashSet<>();
        boolean tasksListed;
        /**
         * Daybook: the range [eventsFrom, eventsTo) the events were fetched for,
         * when they were; an event that would start inside it and is not
         * among them was deleted.
         */
        boolean eventsListed;
        long eventsFrom;
        long eventsTo;
    }

    static boolean dealtWith(Map<String, StandingFindings> findings, StandingStore.Record r) {
        StandingFindings f = findings.get(r.reminder.calendar);
        if (f == null || f.waiting.contains(r.reminder.uid)) return false;
        // A task whose due time the phone cannot tell (an unknown zone) is open, whatever its token says.
        if (r.reminder.task) return f.tasksListed && !f.tasksOutstanding.contains(r.token()) && !f.unresolvedOpenTaskUids.contains(r.reminder.uid);
        if (!f.eventsSeen.contains(r.reminder.uid)) {
            // Absent: deleted, if it starts where the server was asked (one under way or past says nothing).
            long start = r.currentStart();
            return f.eventsListed && r.reminder.hasStart() && start >= f.eventsFrom && start < f.eventsTo;
        }
        return !f.eventsOutstanding.contains(r.reminder.uid);
    }

    private static boolean flagged(IcsMini.Component comp, String name) {
        String flag = comp.text(name);
        return flag != null && flag.trim().equalsIgnoreCase("TRUE");
    }

    /** The value of a Daybook property, or of its legacy name when the new one is absent (the new one wins). */
    static String textOf(IcsMini.Component comp, String name, String legacy) {
        return comp.prop(name) != null ? comp.text(name) : comp.text(legacy);
    }

    /** The value of a hidden flag under either name. */
    static String flagText(IcsMini.Component comp, String name, String legacy) {
        return textOf(comp, name, legacy);
    }

    static boolean flagged(IcsMini.Component comp, String name, String legacy) {
        String flag = textOf(comp, name, legacy);
        return flag != null && flag.trim().equalsIgnoreCase("TRUE");
    }

    /** Daybook: notes in {@code f} what {@code ics} says about persistent events. */
    static void noteStandingEvents(StandingFindings f, String ics, Set<String> self) {
        noteStandingEvents(f, IcsMini.parse(ics), self);
    }

    /** As above, of a text that is parsed already. */
    static void noteStandingEvents(StandingFindings f, List<IcsMini.Component> calendars, Set<String> self) {
        Set<String> persistent = new HashSet<>();
        Set<String> live = new HashSet<>();
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component ev : cal.all("VEVENT")) {
                String uid = ev.text("UID");
                if (uid == null || uid.isEmpty()) continue;
                f.eventsSeen.add(uid);
                if (flagged(ev, PERSISTENT, LEGACY_PERSISTENT)) persistent.add(uid);
                if (!"CANCELLED".equalsIgnoreCase(ev.text("STATUS")) && !declinedBy(ev, self)) live.add(uid);
            }
        }
        for (String uid : persistent) if (live.contains(uid)) f.eventsOutstanding.add(uid);
    }

    /** Daybook: notes in {@code f} the open tasks (and persistent open tasks) of {@code ics}. */
    static void noteStandingTasks(StandingFindings f, String ics) {
        noteStandingTasks(f, IcsMini.parse(ics));
    }

    /** As above, of a text that is parsed already. */
    static void noteStandingTasks(StandingFindings f, List<IcsMini.Component> calendars) {
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component todo : cal.all("VTODO")) {
                if (todo.prop("RECURRENCE-ID") != null || todo.prop("COMPLETED") != null) continue;
                String status = todo.text("STATUS");
                if (status != null && (status.equalsIgnoreCase("COMPLETED") || status.equalsIgnoreCase("CANCELLED"))) continue;
                String uid = todo.text("UID");
                if (uid == null || uid.isEmpty()) continue;
                IcsMini.Time due = IcsMini.parseTime(todo.prop("DUE"));
                if (due != null) {
                    if (due.unresolvedZone) f.unresolvedOpenTaskUids.add(uid);
                    String token = StandingStore.token(uid, true, due.millis);
                    f.openTasks.add(token);
                    if (flagged(todo, PERSISTENT, LEGACY_PERSISTENT)) f.tasksOutstanding.add(token);
                } else {
                    f.openTasks.add(StandingStore.token(uid, true, Reminder.NO_START));
                }
            }
        }
    }

    static int refreshCalDav(ReminderStore store, JSONArray calendars, CalendarSources sources, long now, long horizon,
                             String untitled, String hiddenTitle, String failed, BooleanSupplier stopped, List<String> errors, List<String> log,
                             Map<String, List<AgendaStore.Item>> agenda, Map<String, StandingFindings> standing) {
        return refreshCalDav(store, calendars, sources, now, horizon, untitled, hiddenTitle, failed, stopped, errors, log, agenda, standing, LEAVE_NOW_DEFAULT);
    }

    /** As above; Daybook: {@code leaveNow} titles the "Leave now" reminders of events with a travel time ("Leave now: %1$s"). */
    static int refreshCalDav(ReminderStore store, JSONArray calendars, CalendarSources sources, long now, long horizon,
                             String untitled, String hiddenTitle, String failed, BooleanSupplier stopped, List<String> errors, List<String> log,
                             Map<String, List<AgendaStore.Item>> agenda, Map<String, StandingFindings> standing, String leaveNow) {
        return refreshCalDav(store, calendars, sources, now, horizon, untitled, hiddenTitle, failed, stopped, errors, log, agenda, standing, leaveNow, null);
    }

    /**
     * As above; Daybook: with {@code marks}, a calendar that is as it was at its last whole download, on the server
     * and here, is not downloaded. The caller commits the marks once the agenda and the notifications are done.
     */
    static int refreshCalDav(ReminderStore store, JSONArray calendars, CalendarSources sources, long now, long horizon,
                             String untitled, String hiddenTitle, String failed, BooleanSupplier stopped, List<String> errors, List<String> log,
                             Map<String, List<AgendaStore.Item>> agenda, Map<String, StandingFindings> standing, String leaveNow, RefreshMarks marks) {
        long dayStart = startOfDay(now);
        long agendaEnd = addDays(dayStart, AgendaStore.DAYS);
        // Look past the horizon by the longest common lead time (4 weeks).
        long to = now + horizon + 28L * 86400000L;
        // The clock the store stamps its sets with, not {@code now}.
        long since = System.currentTimeMillis();
        int refreshed = 0;
        for (int i = 0; i < calendars.length() && !stopped.getAsBoolean(); i++) {
            JSONObject cal = calendars.optJSONObject(i);
            if (cal == null || !cal.optBoolean("visible", true) || cal.optString("url").isEmpty()) continue;
            if (pendingBlocks(cal, now)) continue;
            String key = cal.optString("key");
            Set<String> self = emailsOf(cal.optJSONArray("selfEmails"));
            try {
                CalendarSource source = sources.open(cal.optString("username"), cal.optString("password"));
                List<Reminder> reminders = new ArrayList<>();
                List<AgendaStore.Item> items = agenda != null && cal.optBoolean("shown", true) ? new ArrayList<>() : null;
                String fingerprint = null;
                // With changes the app has not sent yet, what is here is part the app's: downloaded as ever.
                if (marks != null && waitingUids(cal).isEmpty()) {
                    // Asked before the download: a change made during it only costs another one the next time.
                    fingerprint = marks.fingerprint(source.state(cal.optString("url")), dayStart, cal, horizon, store != null, items != null);
                    String held = held(store == null ? "" : store.refreshStamp(key), items == null ? 0 : marks.agenda.wholeSince(key));
                    if (marks.unchanged(RefreshMarks.REMINDERS, key, fingerprint, held)) {
                        refreshed++;
                        continue;
                    }
                }
                String color = cal.optString("color");
                boolean expanded = true;
                JSONArray comps = cal.optJSONArray("components");
                boolean events = comps == null || comps.toString().contains("VEVENT");
                boolean tasks = comps == null || comps.toString().contains("VTODO");
                StandingFindings found = new StandingFindings();
                found.waiting.addAll(waitingUids(cal));
                if (events) {
                    for (String ics : source.events(cal.optString("url"), eventsQueryFrom(now), to)) {
                        List<IcsMini.Component> parsed = IcsMini.parse(ics);
                        if (!collectEvents(key, parsed, now, now + horizon, untitled, hiddenTitle, self, leaveNow, reminders)) expanded = false;
                        if (items != null) collectAgendaEvents(key, color, parsed, dayStart, agendaEnd, untitled, hiddenTitle, self, items);
                        noteStandingEvents(found, parsed, self);
                    }
                    found.eventsListed = true;
                    found.eventsFrom = now;
                    found.eventsTo = to;
                }
                if (tasks) {
                    boolean readOnly = cal.optBoolean("readOnly", false);
                    for (String ics : source.tasks(cal.optString("url"))) {
                        List<IcsMini.Component> parsed = IcsMini.parse(ics);
                        collectTasks(key, parsed, now, now + horizon, untitled, readOnly, reminders);
                        if (items != null) collectAgendaTasks(key, color, parsed, agendaEnd, untitled, readOnly, items);
                        noteStandingTasks(found, parsed);
                    }
                    found.tasksListed = true;
                }
                // What the app wrote meanwhile is newer than this download, for the agenda and the notifications on screen as well.
                String stamp = store == null ? "" : expanded ? store.replaceSetStamped(key, reminders, "worker", found.waiting, since) : null;
                boolean current = stamp != null || (!expanded && !store.appWroteAfter(key, since));
                if (standing != null && current) standing.put(key, found);
                if (expanded) {
                    if (items != null && current) agenda.put(key, items);
                    // The agenda is written after this, as of now: until then (or if it is refused) the mark does not hold.
                    if (marks != null) marks.stage(RefreshMarks.REMINDERS, key, fingerprint, held(stamp, items == null ? 0 : now), 0);
                    refreshed++;
                } else {
                    // Server ignored <expand>: keep the app's (fully expanded) reminders.
                    log.add("A server did not expand recurrences");
                }
            } catch (Exception | StackOverflowError | OutOfMemoryError e) {
                // The two errors are what calendar data built to break the parser could still
                // cause. All that this calendar's attempt allocated is garbage once it is caught.
                // The message, or a fixed text: never the class name, which R8 renames in release builds.
                String message = e.getMessage();
                errors.add(cal.optString("name", "?") + ": " + (message != null && !message.isEmpty() ? message : failed));
                log.add("Reminder refresh failed for a calendar: " + e.getClass().getSimpleName());
            }
        }
        return refreshed;
    }

    /** What the phone holds of a calendar: the set of reminders by its stamp, and the refresh the agenda's items are of. Null when the reminders are not a refresh's. */
    private static String held(String stamp, long agendaSince) {
        return stamp == null ? null : stamp + "/" + agendaSince;
    }

    /**
     * Adds the reminders of the events in {@code ics} to {@code out}, up to
     * {@link #MAX_REMINDERS}. Each carries the event's start, which its
     * notification words when it is shown, and the place as the line below
     * it. An event that cannot be made sense of is skipped.
     * Returns false when an RRULE is present, i.e. the server did not expand.
     */
    static boolean collectEvents(String calendarKey, String ics, long from, long to, String untitled, List<Reminder> out) {
        return collectEvents(calendarKey, ics, from, to, untitled, untitled, out);
    }

    /**
     * As above; a hidden event (X-DAYBOOK-HIDDEN:TRUE, src/lib/hidden.ts) is
     * named {@code hiddenTitle}, without its place. Hiding belongs to a series:
     * the web app writes it on the master only, and a server that expands
     * copies it onto the instances it makes but not onto stored overrides, so
     * any VEVENT of a UID that carries it hides all of that UID's.
     */
    static boolean collectEvents(String calendarKey, String ics, long from, long to, String untitled, String hiddenTitle, List<Reminder> out) {
        return collectEvents(calendarKey, ics, from, to, untitled, hiddenTitle, null, out);
    }

    /**
     * As above; Daybook: an invitation the user declined ({@code self}: their
     * addresses, as the app's selfEmailsByAccount) is left out, as in the app.
     */
    static boolean collectEvents(String calendarKey, String ics, long from, long to, String untitled, String hiddenTitle, Set<String> self, List<Reminder> out) {
        return collectEvents(calendarKey, ics, from, to, untitled, hiddenTitle, self, LEAVE_NOW_DEFAULT, out);
    }

    /**
     * As above; Daybook: an event with a travel time (X-DAYBOOK-TRAVEL) also
     * gets a "Leave now" reminder titled by {@code leaveNow} (see leaveNowReminder).
     */
    static boolean collectEvents(String calendarKey, String ics, long from, long to, String untitled, String hiddenTitle, Set<String> self, String leaveNow, List<Reminder> out) {
        return collectEvents(calendarKey, IcsMini.parse(ics), from, to, untitled, hiddenTitle, self, leaveNow, out);
    }

    /** As above, of a text that is parsed already. */
    static boolean collectEvents(String calendarKey, List<IcsMini.Component> calendars, long from, long to, String untitled, String hiddenTitle, Set<String> self, String leaveNow, List<Reminder> out) {
        boolean expanded = true;
        // A fixed-time alarm of a series is one notification, not one per instance.
        Map<String, Integer> absolute = new HashMap<>();
        Set<String> hidden = new HashSet<>();
        Set<String> persistent = new HashSet<>();
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component ev : cal.all("VEVENT")) {
                String uid = ev.text("UID");
                if (uid == null || uid.isEmpty()) continue;
                if (flagged(ev, HIDDEN, LEGACY_HIDDEN)) hidden.add(uid);
                // Daybook: a persistent notification, the series' choice like hiding.
                if (flagged(ev, PERSISTENT, LEGACY_PERSISTENT)) persistent.add(uid);
            }
        }
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component ev : cal.all("VEVENT")) {
                if (ev.prop("RRULE") != null) expanded = false;
                try {
                    if (declinedBy(ev, self)) continue;
                    String uid = ev.text("UID");
                    boolean isHidden = (uid != null && !uid.isEmpty() && hidden.contains(uid)) || flagged(ev, HIDDEN, LEGACY_HIDDEN);
                    boolean isPersistent = (uid != null && !uid.isEmpty() && persistent.contains(uid)) || flagged(ev, PERSISTENT, LEGACY_PERSISTENT);
                    collectEvent(calendarKey, ev, from, to, isHidden ? hiddenTitle : null, untitled, absolute, isPersistent, leaveNow, out);
                } catch (RuntimeException e) {
                    // One odd event costs its own reminders, not the calendar's.
                }
            }
        }
        return expanded;
    }

    /** {@code hiddenTitle} names a hidden event (no place then); null for one that is not. */
    private static void collectEvent(String calendarKey, IcsMini.Component ev, long from, long to, String hiddenTitle, String untitled, Map<String, Integer> absolute, boolean persistent, String leaveNow, List<Reminder> out) {
        if ("CANCELLED".equalsIgnoreCase(ev.text("STATUS"))) return;
        IcsMini.Time start = IcsMini.parseTime(ev.prop("DTSTART"));
        if (start == null) return;
        IcsMini.Time endT = IcsMini.parseTime(ev.prop("DTEND"));
        long end;
        if (endT != null) end = endT.millis;
        else {
            Long dur = IcsMini.parseDuration(ev.text("DURATION"));
            end = start.millis + (dur != null ? dur : (start.allDay ? 86400000L : 0));
        }
        String title = ev.text("SUMMARY");
        if (title == null || title.isEmpty() || title.length() > MAX_REMINDER_TEXT) title = untitled;
        String location = ev.text("LOCATION");
        String place = location == null || location.length() > MAX_REMINDER_TEXT ? "" : location;
        if (hiddenTitle != null) {
            title = hiddenTitle;
            place = "";
        }
        String uid = ev.text("UID");
        if (uid != null && uid.length() > MAX_UID) return;
        List<IcsMini.Component> alarms = ev.all("VALARM");
        Set<Long> kept = keptOffsets(alarms, start.millis, end, start.millis);
        // Daybook: the offsets that fire, before the loop uses them up: a "Leave now" at one of them would be a second notification at the same moment.
        Set<Long> firing = new HashSet<>(kept);
        for (int i = 0; i < alarms.size() && i < MAX_ALARMS_PER_ITEM; i++) {
            if (out.size() >= MAX_REMINDERS) return;
            IcsMini.Component alarm = alarms.get(i);
            Long at = triggerTime(alarm, start.millis, end);
            if (at == null || !kept.remove(at - start.millis) || at < from || at >= to) continue;
            // Where the reminder of the same fixed alarm is, made for another instance: the nearer one keeps it.
            Integer other = absoluteTrigger(alarm) ? absolute.get(uid + "|" + at) : null;
            if (other != null && !nearerAfter(start.millis, out.get(other).start, at)) continue;
            String key = calendarKey + "|" + uid + "|" + start.millis + "|" + (at - start.millis);
            // A key too long to be read back would never fire; it is not made at all.
            if (!Reminder.keyFits(key)) continue;
            Reminder reminder = new Reminder(key, at, title, place, start.floating && !absoluteTrigger(alarm), start.millis, start.allDay, persistent, false, uid, calendarKey);
            if (other != null) {
                out.set(other, reminder);
                continue;
            }
            if (absoluteTrigger(alarm)) absolute.put(uid + "|" + at, out.size());
            out.add(reminder);
        }
        if (out.size() >= MAX_REMINDERS) return;
        Reminder leave = leaveNowReminder(calendarKey, uid, start, travelMinutes(textOf(ev, TRAVEL, LEGACY_TRAVEL)), firing, from, to, title, place, persistent, leaveNow);
        if (leave != null) out.add(leave);
    }

    /**
     * Daybook: an event's travel time as written ("30", " 45 "): whole minutes
     * from 1 to {@link #MAX_TRAVEL_MINUTES}, else null. As src/lib/travel.ts parseTravel.
     */
    static Integer travelMinutes(String value) {
        if (value == null) return null;
        String text = value.trim();
        if (!text.matches("\\d{1,4}")) return null;
        int minutes = Integer.parseInt(text);
        return minutes >= 1 && minutes <= MAX_TRAVEL_MINUTES ? minutes : null;
    }

    /**
     * Daybook: when the "Leave now" reminder of an instance starting at
     * {@code start} fires, or null when it has none: an all-day event, no
     * travel time, or one of its reminders ({@code firing}: their offsets
     * from the start, in ms) already fires at that moment. The same rule as
     * src/lib/travel.ts leaveNowAt.
     */
    static Long leaveNowAt(long start, boolean allDay, Integer travel, Set<Long> firing) {
        if (allDay || travel == null) return null;
        long offset = -travel * 60000L;
        if (firing.contains(offset)) return null;
        return start + offset;
    }

    /**
     * Daybook: the "Leave now" reminder of an instance, when it fires between
     * {@code from} and {@code to}, as src/lib/reminders.ts leaveNowReminder:
     * titled "Leave now: " and the event's title, with its place, keyed by
     * the instance and "leave" with the minutes (never a number, so never
     * taken for an offset by ReminderStore.earlierKey).
     */
    static Reminder leaveNowReminder(String calendarKey, String uid, IcsMini.Time start, Integer travel, Set<Long> firing, long from, long to,
                                     String title, String place, boolean persistent, String leaveNow) {
        Long at = leaveNowAt(start.millis, start.allDay, travel, firing);
        if (at == null || at < from || at >= to) return null;
        String key = calendarKey + "|" + uid + "|" + start.millis + "|leave" + travel;
        if (!Reminder.keyFits(key)) return null;
        String format = leaveNow == null || !leaveNow.contains("%1$s") ? LEAVE_NOW_DEFAULT : leaveNow;
        return new Reminder(key, at, format.replace("%1$s", title), place, start.floating, start.millis, false, persistent, false, uid, calendarKey);
    }

    /** As {@link #collectEvents}, for the tasks in {@code ics}. */
    static void collectTasks(String calendarKey, String ics, long from, long to, String untitled, List<Reminder> out) {
        collectTasks(calendarKey, ics, from, to, untitled, false, out);
    }

    /** As above; when {@code readOnly} is true, task reminders must not offer Done. */
    static void collectTasks(String calendarKey, String ics, long from, long to, String untitled, boolean readOnly, List<Reminder> out) {
        collectTasks(calendarKey, IcsMini.parse(ics), from, to, untitled, readOnly, out);
    }

    /** As above, of a text that is parsed already. */
    static void collectTasks(String calendarKey, List<IcsMini.Component> calendars, long from, long to, String untitled, boolean readOnly, List<Reminder> out) {
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component todo : cal.all("VTODO")) {
                try {
                    collectTask(calendarKey, todo, from, to, untitled, readOnly, out);
                } catch (RuntimeException e) {
                    // One odd task costs its own reminders, not the calendar's.
                }
            }
        }
    }

    private static void collectTask(String calendarKey, IcsMini.Component todo, long from, long to, String untitled, boolean readOnly, List<Reminder> out) {
        String status = todo.text("STATUS");
        if (status != null && (status.equalsIgnoreCase("COMPLETED") || status.equalsIgnoreCase("CANCELLED"))) return;
        if (todo.prop("COMPLETED") != null || todo.prop("RECURRENCE-ID") != null) return;
        IcsMini.Time due = IcsMini.parseTime(todo.prop("DUE"));
        IcsMini.Time start = IcsMini.parseTime(todo.prop("DTSTART"));
        // Daybook: as the app (src/lib/reminders.ts): only a task with a due date reminds.
        if (due == null) return;
        long dueMs = due.millis;
        boolean dueAllDay = due.allDay;
        long startMs = start != null ? start.millis : dueMs;
        // The reminder follows the due time, as the app does (dueFloating), not DTSTART's zone.
        boolean floating = due.floating;
        String title = todo.text("SUMMARY");
        if (title == null || title.isEmpty() || title.length() > MAX_REMINDER_TEXT) title = untitled;
        String uid = todo.text("UID");
        if (uid != null && uid.length() > MAX_UID) return;
        List<IcsMini.Component> alarms = todo.all("VALARM");
        Set<Long> kept = keptOffsets(alarms, startMs, dueMs, dueMs);
        for (int i = 0; i < alarms.size() && i < MAX_ALARMS_PER_ITEM; i++) {
            if (out.size() >= MAX_REMINDERS) return;
            IcsMini.Component alarm = alarms.get(i);
            // Offsets only, as the app.
            if (absoluteTrigger(alarm)) continue;
            Long at = triggerTime(alarm, startMs, dueMs);
            if (at == null || !kept.remove(at - dueMs) || at < from || at >= to) continue;
            String key = calendarKey + "|" + uid + "|" + dueMs + "|" + (at - dueMs);
            if (!Reminder.keyFits(key)) continue;
            out.add(new Reminder(key, at, title, "", floating && !absoluteTrigger(alarm), dueMs, dueAllDay, flagged(todo, PERSISTENT, LEGACY_PERSISTENT), true, uid, calendarKey, readOnly));
        }
    }

    // -------------------------------------------------------------------------
    // Daybook: the agenda (AgendaStore) of the widget and the morning summary

    /**
     * Where the events query starts: the start of today, not now. A server judges an all-day event
     * by dates (in UTC or the calendar's zone), so in the evening a query from now can miss today's
     * all-day events and the widget would lose them. What is over is dropped when collected
     * (reminders from now, the agenda from the start of today) and by the widget.
     */
    static long eventsQueryFrom(long now) {
        return Math.min(now, startOfDay(now));
    }

    static long startOfDay(long millis) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(millis);
        c.set(java.util.Calendar.HOUR_OF_DAY, 0);
        c.set(java.util.Calendar.MINUTE, 0);
        c.set(java.util.Calendar.SECOND, 0);
        c.set(java.util.Calendar.MILLISECOND, 0);
        return c.getTimeInMillis();
    }

    static long addDays(long dayStart, int days) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(dayStart);
        c.add(java.util.Calendar.DAY_OF_MONTH, days);
        return c.getTimeInMillis();
    }

    /**
     * The events in {@code ics} that take place between {@code from} and
     * {@code to}, as the agenda keeps them: not cancelled ones, a hidden one
     * (see collectEvents) by {@code hiddenTitle} without its place. The
     * server expanded the series (else there are no reminders either).
     */
    static void collectAgendaEvents(String calendarKey, String color, String ics, long from, long to, String untitled, String hiddenTitle, List<AgendaStore.Item> out) {
        collectAgendaEvents(calendarKey, color, ics, from, to, untitled, hiddenTitle, null, out);
    }

    /** As above, without the invitations the user declined. */
    static void collectAgendaEvents(String calendarKey, String color, String ics, long from, long to, String untitled, String hiddenTitle, Set<String> self, List<AgendaStore.Item> out) {
        collectAgendaEvents(calendarKey, color, IcsMini.parse(ics), from, to, untitled, hiddenTitle, self, out);
    }

    /** As above, of a text that is parsed already. */
    static void collectAgendaEvents(String calendarKey, String color, List<IcsMini.Component> calendars, long from, long to, String untitled, String hiddenTitle, Set<String> self, List<AgendaStore.Item> out) {
        Set<String> hidden = new HashSet<>();
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component ev : cal.all("VEVENT")) {
                String uid = ev.text("UID");
                if (uid != null && !uid.isEmpty() && flagged(ev, HIDDEN, LEGACY_HIDDEN)) hidden.add(uid);
            }
        }
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component ev : cal.all("VEVENT")) {
                if (out.size() >= AgendaStore.MAX_ITEMS) return;
                try {
                    if ("CANCELLED".equalsIgnoreCase(ev.text("STATUS")) || ev.prop("RRULE") != null || declinedBy(ev, self)) continue;
                    IcsMini.Time start = IcsMini.parseTime(ev.prop("DTSTART"));
                    if (start == null) continue;
                    IcsMini.Time endT = IcsMini.parseTime(ev.prop("DTEND"));
                    long end;
                    if (endT != null) end = endT.millis;
                    else {
                        Long dur = IcsMini.parseDuration(ev.text("DURATION"));
                        end = start.millis + (dur != null ? dur : (start.allDay ? 86400000L : 0));
                    }
                    if (start.millis >= to || (end <= from && start.millis < from)) continue;
                    String uid = ev.text("UID");
                    boolean isHidden = (uid != null && !uid.isEmpty() && hidden.contains(uid)) || flagged(ev, HIDDEN, LEGACY_HIDDEN);
                    String title = ev.text("SUMMARY");
                    if (title == null || title.isEmpty() || title.length() > MAX_REMINDER_TEXT) title = untitled;
                    String place = ev.text("LOCATION");
                    if (place == null || place.length() > MAX_REMINDER_TEXT) place = "";
                    out.add(new AgendaStore.Item(isHidden ? hiddenTitle : title, start.millis, end, start.allDay, false, color, isHidden ? "" : place, calendarKey, uid == null ? "" : uid, start.floating));
                } catch (RuntimeException e) {
                    // One odd event is left out.
                }
            }
        }
    }

    /** The open tasks in {@code ics} due (or, without a due date, starting) before {@code to}: overdue ones too. */
    static void collectAgendaTasks(String calendarKey, String color, String ics, long to, String untitled, List<AgendaStore.Item> out) {
        collectAgendaTasks(calendarKey, color, ics, to, untitled, false, out);
    }

    /** As above; when {@code readOnly} is true, the UID is omitted so widgets and summaries offer no Done button. */
    static void collectAgendaTasks(String calendarKey, String color, String ics, long to, String untitled, boolean readOnly, List<AgendaStore.Item> out) {
        collectAgendaTasks(calendarKey, color, IcsMini.parse(ics), to, untitled, readOnly, out);
    }

    /** As above, of a text that is parsed already. */
    static void collectAgendaTasks(String calendarKey, String color, List<IcsMini.Component> calendars, long to, String untitled, boolean readOnly, List<AgendaStore.Item> out) {
        for (IcsMini.Component cal : calendars) {
            for (IcsMini.Component todo : cal.all("VTODO")) {
                if (out.size() >= AgendaStore.MAX_ITEMS) return;
                try {
                    String status = todo.text("STATUS");
                    if (status != null && (status.equalsIgnoreCase("COMPLETED") || status.equalsIgnoreCase("CANCELLED"))) continue;
                    if (todo.prop("COMPLETED") != null || todo.prop("RECURRENCE-ID") != null) continue;
                    // As the app (src/daybook/agenda.ts): tasks with a due date.
                    IcsMini.Time due = IcsMini.parseTime(todo.prop("DUE"));
                    if (due == null || due.millis >= to) continue;
                    String title = todo.text("SUMMARY");
                    if (title == null || title.isEmpty() || title.length() > MAX_REMINDER_TEXT) title = untitled;
                    String uid = readOnly ? "" : todo.text("UID");
                    out.add(new AgendaStore.Item(title, due.millis, due.millis, due.allDay, true, color, "", calendarKey, uid == null ? "" : uid, due.floating));
                } catch (RuntimeException e) {
                    // One odd task is left out.
                }
            }
        }
    }

    /**
     * The offsets from {@code anchor} (the item's time) of the alarms that may
     * set off a notification: distinct, at most {@link #MAX_NOTIFICATIONS_PER_ITEM},
     * those nearest the item's time, and of two as far from it the one before
     * it (as src/lib/reminders.ts cappedAlarms, whose minutes count before the
     * item: there the larger wins a tie, here, where an offset before the item
     * is negative, the smaller). Each offset is used once.
     */
    static Set<Long> keptOffsets(List<IcsMini.Component> alarms, long start, long end, long anchor) {
        Set<Long> distinct = new LinkedHashSet<>();
        for (int i = 0; i < alarms.size() && i < MAX_ALARMS_PER_ITEM; i++) {
            Long at = triggerTime(alarms.get(i), start, end);
            if (at != null) distinct.add(at - anchor);
        }
        List<Long> sorted = new ArrayList<>(distinct);
        sorted.sort((a, b) -> {
            int byDistance = Long.compare(Math.abs(a), Math.abs(b));
            return byDistance != 0 ? byDistance : Long.compare(a, b);
        });
        return new LinkedHashSet<>(sorted.subList(0, Math.min(MAX_NOTIFICATIONS_PER_ITEM, sorted.size())));
    }

    /** The addresses in a JSON array, lower case. */
    static Set<String> emailsOf(JSONArray list) {
        Set<String> out = new HashSet<>();
        for (int i = 0; list != null && i < list.length(); i++) {
            String e = list.optString(i, "").trim().toLowerCase(java.util.Locale.ROOT);
            if (!e.isEmpty()) out.add(e);
        }
        return out;
    }

    /** The address in an ORGANIZER or ATTENDEE value ("mailto:a@b"), lower case. */
    static String emailOf(String value) {
        String v = value == null ? "" : value.trim();
        if (v.regionMatches(true, 0, "mailto:", 0, 7)) v = v.substring(7);
        return v.toLowerCase(java.util.Locale.ROOT);
    }

    /**
     * Whether the user declined this invitation: the PARTSTAT of the attendee
     * with one of their addresses, unless they organise it (as the app's
     * selfStatusOf in src/lib/ical/events.ts).
     */
    static boolean declinedBy(IcsMini.Component ev, Set<String> self) {
        if (self == null || self.isEmpty()) return false;
        IcsMini.Prop organizer = ev.prop("ORGANIZER");
        if (organizer != null && self.contains(emailOf(organizer.value))) return false;
        for (IcsMini.Prop p : ev.props) {
            if (p.name.equals("ATTENDEE") && self.contains(emailOf(p.value))) return "DECLINED".equalsIgnoreCase(p.param("PARTSTAT"));
        }
        return false;
    }

    /** Of two instances a fixed alarm at {@code at} could go with, whether {@code a} is the better one: the first at or after it, else the last before it (as src/lib/reminders.ts). */
    private static boolean nearerAfter(long a, long b, long at) {
        if (a >= at != b >= at) return a >= at;
        return a >= at ? a < b : a > b;
    }

    /** True when the alarm names a point in time instead of an offset from the event. */
    static boolean absoluteTrigger(IcsMini.Component alarm) {
        IcsMini.Prop trigger = alarm.prop("TRIGGER");
        return trigger != null && ("DATE-TIME".equalsIgnoreCase(trigger.param("VALUE")) || (!trigger.value.contains("P") && trigger.value.length() >= 15));
    }

    /** Absolute time of a VALARM trigger relative to start (default) or end. */
    static Long triggerTime(IcsMini.Component alarm, long start, long end) {
        IcsMini.Prop trigger = alarm.prop("TRIGGER");
        if (trigger == null) return null;
        String action = alarm.text("ACTION");
        if (action != null && !action.equalsIgnoreCase("DISPLAY") && !action.equalsIgnoreCase("AUDIO") && !action.equalsIgnoreCase("EMAIL")) return null;
        if (absoluteTrigger(alarm)) {
            IcsMini.Time t = IcsMini.parseTime(trigger);
            return t == null ? null : t.millis;
        }
        Long offset = IcsMini.parseDuration(trigger.value);
        if (offset == null) return null;
        long base = "END".equalsIgnoreCase(trigger.param("RELATED")) ? end : start;
        return shifted(base, offset);
    }

    /**
     * {@code base} moved by {@code offset} as src/lib/reminders.ts triggerAt does: whole days by the
     * device's calendar (a day is not 24 hours when the clocks change in between), the rest exactly.
     * Returns null for absurd offsets (> 1000 years) to avoid integer overflow in Calendar.add.
     */
    static Long shifted(long base, long offset) {
        long days = offset / 86400000L;
        if (Math.abs(days) > 365_000L) return null;
        if (days == 0) return base + offset;
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.setTimeInMillis(base);
        c.add(java.util.Calendar.DAY_OF_MONTH, (int) days);
        return c.getTimeInMillis() + (offset - days * 86400000L);
    }
}
