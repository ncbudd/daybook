package org.ncbudd.daybook.reminders;

import android.Manifest;
import android.content.ContentProviderOperation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.provider.CalendarContract;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.function.BooleanSupplier;

import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Daybook: copies the events of the app's CalDAV calendars into a read-only
 * calendar of Android's own (CalendarContract), so that Android Auto, widgets
 * and other apps see them. One "Daybook" local account; one Android calendar
 * per app calendar, keyed by the app's calendar id; events from 30 days back
 * to a year ahead, repeats expanded by the server into single instances. No
 * alarms: the app sets its own reminders, so nothing rings twice.
 *
 * Runs in the background refresh (ReminderSyncWorker) while the app has
 * turned it on and has the calendar permission; turning it off removes it all.
 */
public final class PhoneCalendarMirror {
    static final String ACCOUNT_NAME = "Daybook";
    static final String ACCOUNT_TYPE = CalendarContract.ACCOUNT_TYPE_LOCAL;
    static final long PAST_MS = 30L * 86400000L;
    static final long AHEAD_MS = 366L * 86400000L;
    /** More instances than this in one calendar and year is not a real calendar; the rest is left out. */
    static final int MAX_EVENTS_PER_CALENDAR = 20000;
    static final int MAX_TEXT = 500;
    private static final int BATCH = 50;
    /** Approximate Binder transaction payload budget per applyBatch call to avoid TransactionTooLargeException. */
    private static final int MAX_BATCH_BYTES = 256 * 1024;
    private static final String PREFS = "daybook_phone_calendar";
    /** Whether the Daybook account may have calendars in Android's calendar (unknown counts as yes). */
    private static final String KEY_PRESENT = "present";
    private static final String VAULT_ERROR = "daybook.phoneCalendarError";
    /**
     * Set the moment the app turns the copy off (setEnabled), before the sync configuration reaches the
     * vault: a run that started with the old configuration reads it at its start and again before it
     * writes, so "off" holds even against a run already under way.
     */
    private static final String KEY_DISABLED = "disabled";
    /**
     * One copy run (or removal) at a time: the periodic and the one-time
     * refresh can run together, and two runs that both find no calendar would
     * each create one.
     */
    private static final Object MIRROR_LOCK = new Object();

    private PhoneCalendarMirror() {}

    /** One instance as it goes into Android's calendar. */
    static final class Row {
        final String syncId;
        final String title;
        final String location;
        final long start;
        final long end;
        final boolean allDay;
        final String hash;

        Row(String syncId, String title, String location, long start, long end, boolean allDay) {
            this.syncId = syncId;
            this.title = title;
            this.location = location;
            this.start = start;
            this.end = end;
            this.allDay = allDay;
            this.hash = digest(title + "\u0000" + location + "\u0000" + start + "\u0000" + end + "\u0000" + allDay);
        }
    }

    public static boolean hasPermission(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * The instances of the events in {@code icsList} (the server's expanded
     * answers), or null when an RRULE shows the server did not expand. All-day
     * instances run from UTC midnight to UTC midnight, as Android wants them.
     */
    static List<Row> rowsOf(List<String> icsList, String untitled) {
        return rowsOf(icsList, untitled, untitled, null);
    }

    /**
     * As above; Daybook: a hidden event (X-DAYBOOK-HIDDEN, any VEVENT of its
     * UID, as ReminderSyncWorker.collectEvents) is copied as {@code hiddenTitle}
     * without its place, and invitations the user declined are left out.
     */
    static List<Row> rowsOf(List<String> icsList, String untitled, String hiddenTitle, Set<String> self) {
        Map<String, Row> rows = new LinkedHashMap<>();
        for (String ics : icsList) {
            // Each text is one event with its exceptions: what hides one of them hides all of it.
            List<IcsMini.Component> parsed = IcsMini.parse(ics);
            Set<String> hidden = new HashSet<>();
            for (IcsMini.Component cal : parsed) {
                for (IcsMini.Component ev : cal.all("VEVENT")) {
                    String uid = ev.text("UID");
                    if (uid != null && !uid.isEmpty() && ReminderSyncWorker.flagged(ev, ReminderSyncWorker.HIDDEN, ReminderSyncWorker.LEGACY_HIDDEN)) {
                        hidden.add(uid);
                    }
                }
            }
            for (IcsMini.Component cal : parsed) {
                for (IcsMini.Component ev : cal.all("VEVENT")) {
                    if (ev.prop("RRULE") != null) return null;
                    if ("CANCELLED".equalsIgnoreCase(ev.text("STATUS")) || ReminderSyncWorker.declinedBy(ev, self)) continue;
                    IcsMini.Time start = IcsMini.parseTime(ev.prop("DTSTART"));
                    if (start == null) continue;
                    IcsMini.Time endT = IcsMini.parseTime(ev.prop("DTEND"));
                    long end;
                    if (endT != null) end = endT.millis;
                    else {
                        Long dur = IcsMini.parseDuration(ev.text("DURATION"));
                        end = start.millis + (dur != null ? dur : (start.allDay ? 86400000L : 0));
                    }
                    long s = start.millis;
                    if (start.allDay) {
                        long days = Math.max(1, Math.round((end - start.millis) / 86400000.0));
                        s = utcMidnightOf(start.millis);
                        end = s + days * 86400000L;
                    } else if (end < s) {
                        end = s;
                    }
                    String uid = ev.text("UID");
                    boolean isHidden = (uid != null && !uid.isEmpty() && hidden.contains(uid))
                        || ReminderSyncWorker.flagged(ev, ReminderSyncWorker.HIDDEN, ReminderSyncWorker.LEGACY_HIDDEN);
                    String title = isHidden ? hiddenTitle : clip(ev.text("SUMMARY"));
                    if (title.isEmpty()) title = untitled;
                    String syncId = (uid == null ? "" : uid) + "|" + s;
                    if (syncId.length() > 1100) continue;
                    rows.put(syncId, new Row(syncId, title, isHidden ? "" : clip(ev.text("LOCATION")), s, end, start.allDay));
                    if (rows.size() >= MAX_EVENTS_PER_CALENDAR) return new ArrayList<>(rows.values());
                }
            }
        }
        return new ArrayList<>(rows.values());
    }

    /** The UTC midnight of the date that `localMidnight` (a floating DATE, read in the device's zone) falls on. */
    static long utcMidnightOf(long localMidnight) {
        Calendar local = Calendar.getInstance();
        local.setTimeInMillis(localMidnight);
        Calendar utc = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        utc.clear();
        utc.set(local.get(Calendar.YEAR), local.get(Calendar.MONTH), local.get(Calendar.DAY_OF_MONTH), 0, 0, 0);
        return utc.getTimeInMillis();
    }

    private static String clip(String text) {
        if (text == null) return "";
        String t = text.trim();
        return t.length() > MAX_TEXT ? t.substring(0, MAX_TEXT) : t;
    }

    private static String digest(String text) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 12; i++) sb.append(String.format("%02x", d[i]));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(text.hashCode());
        }
    }

    static Uri asSyncAdapter(Uri uri) {
        return uri.buildUpon()
            .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, ACCOUNT_NAME)
            .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, ACCOUNT_TYPE)
            .build();
    }

    /**
     * The calendars to keep, by sync id (the first of each, in query order),
     * from parallel lists of sync ids and row ids; the ids of the others,
     * doubles a past race left behind, go to {@code extra}.
     */
    static Map<String, Long> dedupeCalendars(List<String> syncIds, List<Long> ids, List<Long> extra) {
        Map<String, Long> out = new LinkedHashMap<>();
        for (int i = 0; i < syncIds.size() && i < ids.size(); i++) {
            String key = syncIds.get(i);
            if (out.containsKey(key)) extra.add(ids.get(i));
            else out.put(key, ids.get(i));
        }
        return out;
    }

    /** A calendar of the Daybook account as Android has it. */
    static final class OwnCalendar {
        final long id;
        final String name;
        final int color;
        final int access;
        final int visible;
        final int syncEvents;

        OwnCalendar(long id, String name, int color, int access, int visible, int syncEvents) {
            this.id = id;
            this.name = name;
            this.color = color;
            this.access = access;
            this.visible = visible;
            this.syncEvents = syncEvents;
        }

        /** Whether it is as the copy wants it: writing it again would wake every app that watches the phone's calendar. */
        boolean is(String name, int color) {
            return name.equals(this.name) && color == this.color && access == CalendarContract.Calendars.CAL_ACCESS_READ && visible == 1 && syncEvents == 1;
        }
    }

    /**
     * The Android calendars of the Daybook account, by the app calendar key
     * they mirror. A second calendar of the same key (made by two runs at
     * once, before the lock) is removed with its events.
     */
    private static Map<String, OwnCalendar> ownCalendars(ContentResolver cr) {
        List<String> syncIds = new ArrayList<>();
        List<Long> ids = new ArrayList<>();
        Map<Long, OwnCalendar> byId = new HashMap<>();
        try (Cursor c = cr.query(CalendarContract.Calendars.CONTENT_URI,
            new String[] {CalendarContract.Calendars._ID, CalendarContract.Calendars._SYNC_ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.CALENDAR_COLOR,
                CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.VISIBLE, CalendarContract.Calendars.SYNC_EVENTS},
            CalendarContract.Calendars.ACCOUNT_NAME + "=? AND " + CalendarContract.Calendars.ACCOUNT_TYPE + "=?",
            new String[] {ACCOUNT_NAME, ACCOUNT_TYPE}, CalendarContract.Calendars._ID + " ASC")) {
            while (c != null && c.moveToNext()) {
                syncIds.add(String.valueOf(c.getString(1)));
                ids.add(c.getLong(0));
                byId.put(c.getLong(0), new OwnCalendar(c.getLong(0), c.getString(2), c.getInt(3), c.getInt(4), c.getInt(5), c.getInt(6)));
            }
        }
        List<Long> extra = new ArrayList<>();
        Map<String, OwnCalendar> out = new LinkedHashMap<>();
        for (Map.Entry<String, Long> e : dedupeCalendars(syncIds, ids, extra).entrySet()) out.put(e.getKey(), byId.get(e.getValue()));
        for (Long id : extra) {
            try {
                cr.delete(asSyncAdapter(CalendarContract.Calendars.CONTENT_URI), CalendarContract.Calendars._ID + "=?", new String[] {String.valueOf(id)});
            } catch (RuntimeException e) {
                // Tried again on the next run.
            }
        }
        return out;
    }

    private static int colorOf(String hex) {
        try {
            return hex == null || hex.isEmpty() ? 0xFF9C4219 : Color.parseColor(hex);
        } catch (IllegalArgumentException e) {
            return 0xFF9C4219;
        }
    }

    private static long ensureCalendar(ContentResolver cr, Map<String, OwnCalendar> own, String key, String name, String color) {
        if (name.isEmpty()) name = "Daybook";
        OwnCalendar there = own.get(key);
        if (there != null && there.is(name, colorOf(color))) return there.id;
        ContentValues v = new ContentValues();
        v.put(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, name);
        v.put(CalendarContract.Calendars.CALENDAR_COLOR, colorOf(color));
        v.put(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.CAL_ACCESS_READ);
        v.put(CalendarContract.Calendars.VISIBLE, 1);
        v.put(CalendarContract.Calendars.SYNC_EVENTS, 1);
        if (there != null) {
            cr.update(asSyncAdapter(CalendarContract.Calendars.CONTENT_URI), v, CalendarContract.Calendars._ID + "=?", new String[] {String.valueOf(there.id)});
            return there.id;
        }
        v.put(CalendarContract.Calendars.ACCOUNT_NAME, ACCOUNT_NAME);
        v.put(CalendarContract.Calendars.ACCOUNT_TYPE, ACCOUNT_TYPE);
        v.put(CalendarContract.Calendars.NAME, key);
        v.put(CalendarContract.Calendars._SYNC_ID, key);
        v.put(CalendarContract.Calendars.OWNER_ACCOUNT, ACCOUNT_NAME);
        v.put(CalendarContract.Calendars.CALENDAR_TIME_ZONE, TimeZone.getDefault().getID());
        Uri made = cr.insert(asSyncAdapter(CalendarContract.Calendars.CONTENT_URI), v);
        return made == null ? -1 : Long.parseLong(made.getLastPathSegment());
    }

    /** Brings one Android calendar to exactly `rows`: inserts, changes and removes. Returns the instance count. */
    private static int replaceEvents(ContentResolver cr, long calendarId, List<Row> rows) throws Exception {
        Map<String, long[]> existing = new HashMap<>();
        Map<String, String> hashes = new HashMap<>();
        try (Cursor c = cr.query(CalendarContract.Events.CONTENT_URI,
            new String[] {CalendarContract.Events._ID, CalendarContract.Events._SYNC_ID, CalendarContract.Events.SYNC_DATA1},
            CalendarContract.Events.CALENDAR_ID + "=?", new String[] {String.valueOf(calendarId)}, null)) {
            while (c != null && c.moveToNext()) {
                String sid = c.getString(1);
                if (sid == null || existing.containsKey(sid)) {
                    // A row with no or a doubled key is not ours to keep.
                    existing.put("#" + c.getLong(0), new long[] {c.getLong(0)});
                    continue;
                }
                existing.put(sid, new long[] {c.getLong(0)});
                hashes.put(sid, c.getString(2));
            }
        }
        ArrayList<ContentProviderOperation> ops = new ArrayList<>();
        int batchBytes = 0;
        Set<String> keep = new HashSet<>();
        Uri events = asSyncAdapter(CalendarContract.Events.CONTENT_URI);
        String zone = TimeZone.getDefault().getID();
        for (Row r : rows) {
            keep.add(r.syncId);
            long[] found = existing.get(r.syncId);
            if (found != null && r.hash.equals(hashes.get(r.syncId))) continue;
            int opBytes = 256 + 2 * (r.title.length() + r.location.length() + r.syncId.length() + r.hash.length());
            if (!ops.isEmpty() && (ops.size() >= BATCH || batchBytes + opBytes > MAX_BATCH_BYTES)) {
                flush(cr, ops);
                batchBytes = 0;
            }
            ContentValues v = new ContentValues();
            v.put(CalendarContract.Events.CALENDAR_ID, calendarId);
            v.put(CalendarContract.Events.TITLE, r.title);
            v.put(CalendarContract.Events.EVENT_LOCATION, r.location);
            v.put(CalendarContract.Events.DTSTART, r.start);
            v.put(CalendarContract.Events.DTEND, r.end);
            v.put(CalendarContract.Events.ALL_DAY, r.allDay ? 1 : 0);
            v.put(CalendarContract.Events.EVENT_TIMEZONE, r.allDay ? "UTC" : zone);
            v.put(CalendarContract.Events.HAS_ALARM, 0);
            v.put(CalendarContract.Events.AVAILABILITY, CalendarContract.Events.AVAILABILITY_BUSY);
            v.put(CalendarContract.Events._SYNC_ID, r.syncId);
            v.put(CalendarContract.Events.SYNC_DATA1, r.hash);
            if (found == null) ops.add(ContentProviderOperation.newInsert(events).withValues(v).build());
            else ops.add(ContentProviderOperation.newUpdate(events).withSelection(CalendarContract.Events._ID + "=?", new String[] {String.valueOf(found[0])}).withValues(v).build());
            batchBytes += opBytes;
            if (ops.size() >= BATCH || batchBytes >= MAX_BATCH_BYTES) {
                flush(cr, ops);
                batchBytes = 0;
            }
        }
        for (Map.Entry<String, long[]> e : existing.entrySet()) {
            if (keep.contains(e.getKey())) continue;
            ops.add(ContentProviderOperation.newDelete(events).withSelection(CalendarContract.Events._ID + "=?", new String[] {String.valueOf(e.getValue()[0])}).build());
            batchBytes += 128;
            if (ops.size() >= BATCH || batchBytes >= MAX_BATCH_BYTES) {
                flush(cr, ops);
                batchBytes = 0;
            }
        }
        flush(cr, ops);
        return rows.size();
    }

    private static void flush(ContentResolver cr, ArrayList<ContentProviderOperation> ops) throws Exception {
        if (ops.isEmpty()) return;
        cr.applyBatch(CalendarContract.AUTHORITY, ops);
        ops.clear();
    }

    /**
     * Mirrors the visible event calendars of {@code calendars} (the app's sync
     * configuration). A calendar that fails keeps its last copy. Calendars no
     * longer in the configuration are removed. Returns the instances written.
     */
    public static int run(Context context, JSONArray calendars, ReminderSyncWorker.CalendarSources sources, BooleanSupplier stopped, List<String> errors) {
        return run(context, calendars, sources, stopped, errors, "(No title)");
    }

    /** As above; hidden events are copied as {@code hiddenTitle}. */
    public static int run(Context context, JSONArray calendars, ReminderSyncWorker.CalendarSources sources, BooleanSupplier stopped, List<String> errors, String hiddenTitle) {
        return run(context, calendars, sources, stopped, errors, hiddenTitle, null);
    }

    /** As above; with {@code marks}, a calendar that is as it was at its last whole copy is not downloaded. */
    static int run(Context context, JSONArray calendars, ReminderSyncWorker.CalendarSources sources, BooleanSupplier stopped, List<String> errors, String hiddenTitle, RefreshMarks marks) {
        synchronized (MIRROR_LOCK) {
            return runLocked(context, calendars, sources, stopped, errors, hiddenTitle, marks);
        }
    }

    private static int runLocked(Context context, JSONArray calendars, ReminderSyncWorker.CalendarSources sources, BooleanSupplier stopped, List<String> errors, String hiddenTitle, RefreshMarks marks) {
        if (!hasPermission(context)) {
            record(context, 0, "Calendar permission not granted");
            return 0;
        }
        // Turned off in the app, though this run was started with the configuration from before: nothing is written.
        if (isDisabled(context)) {
            removeIfPresentLocked(context);
            return 0;
        }
        ContentResolver cr = context.getContentResolver();
        Map<String, OwnCalendar> own;
        try {
            own = ownCalendars(cr);
        } catch (RuntimeException e) {
            // The permission taken back in between, or a provider of the ROM that fails: the copy waits.
            String message = "Phone calendar: " + (e.getMessage() != null && !e.getMessage().isEmpty() ? e.getMessage() : "not readable");
            errors.add(message);
            record(context, 0, message);
            return 0;
        }
        setPresent(context, true);
        Set<String> wanted = new HashSet<>();
        long now = System.currentTimeMillis();
        int total = 0;
        String untitled = "(No title)";
        List<String> failures = new ArrayList<>();
        boolean off = false;
        for (int i = 0; calendars != null && i < calendars.length() && !stopped.getAsBoolean(); i++) {
            JSONObject cal = calendars.optJSONObject(i);
            // Daybook: a calendar hidden in the app (shown false) is not copied either.
            if (cal == null || !cal.optBoolean("visible", true) || !cal.optBoolean("shown", true) || cal.optString("url").isEmpty()) continue;
            JSONArray comps = cal.optJSONArray("components");
            if (comps != null && !comps.toString().contains("VEVENT")) continue;
            String key = cal.optString("key");
            wanted.add(key);
            try {
                ReminderSyncWorker.CalendarSource source = sources.open(cal.optString("username"), cal.optString("password"));
                String fingerprint = null;
                if (marks != null) {
                    fingerprint = marks.fingerprint(source.state(cal.optString("url")), ReminderSyncWorker.startOfDay(now), cal, hiddenTitle);
                    OwnCalendar there = own.get(key);
                    if (marks.unchanged(RefreshMarks.PHONE_CALENDAR, key, fingerprint, there == null ? null : String.valueOf(there.id))) {
                        total += marks.count(RefreshMarks.PHONE_CALENDAR, key);
                        continue;
                    }
                }
                List<Row> rows = rowsOf(source.events(cal.optString("url"), now - PAST_MS, now + AHEAD_MS), untitled, hiddenTitle, ReminderSyncWorker.emailsOf(cal.optJSONArray("selfEmails")));
                if (rows == null) {
                    failures.add(cal.optString("name", "?") + ": the server did not expand repeating events");
                    continue;
                }
                // Fetching took a while: the copy may have been turned off meanwhile.
                if (isDisabled(context)) {
                    off = true;
                    break;
                }
                // Half a copy (stopped, or refused by Android) must not pass for a whole one.
                if (marks != null) marks.forget(RefreshMarks.PHONE_CALENDAR, key);
                long id = ensureCalendar(cr, own, key, cal.optString("name"), cal.optString("color"));
                if (id < 0) throw new IllegalStateException("Android did not create the calendar");
                int copied = replaceEvents(cr, id, rows);
                total += copied;
                if (marks != null) {
                    marks.stage(RefreshMarks.PHONE_CALENDAR, key, fingerprint, String.valueOf(id), copied);
                    marks.commit();
                }
            } catch (Exception | StackOverflowError | OutOfMemoryError e) {
                String message = e.getMessage();
                failures.add(cal.optString("name", "?") + ": " + (message != null && !message.isEmpty() ? message : "copy failed"));
            }
        }
        if (off || isDisabled(context)) {
            // What this run wrote (or an earlier one left) goes again.
            removeIfPresentLocked(context);
            return 0;
        }
        if (!stopped.getAsBoolean()) {
            for (Map.Entry<String, OwnCalendar> e : own.entrySet()) {
                if (wanted.contains(e.getKey())) continue;
                try {
                    cr.delete(asSyncAdapter(CalendarContract.Calendars.CONTENT_URI), CalendarContract.Calendars._ID + "=?", new String[] {String.valueOf(e.getValue().id)});
                } catch (RuntimeException ex) {
                    failures.add("A calendar that is no longer shown could not be removed");
                }
            }
        }
        errors.addAll(failures);
        record(context, total, failures.isEmpty() ? null : String.join("\n", failures));
        return total;
    }

    /** Removes every calendar of the Daybook account, with its events. Waits for a copy run that is under way. */
    public static void removeAll(Context context) {
        if (!hasPermission(context)) return;
        synchronized (MIRROR_LOCK) {
            ContentResolver cr = context.getContentResolver();
            cr.delete(asSyncAdapter(CalendarContract.Calendars.CONTENT_URI),
                CalendarContract.Calendars.ACCOUNT_NAME + "=? AND " + CalendarContract.Calendars.ACCOUNT_TYPE + "=?",
                new String[] {ACCOUNT_NAME, ACCOUNT_TYPE});
            setPresent(context, false);
            record(context, 0, null);
        }
    }

    /**
     * Daybook: with the copy turned off, removes what a run that was already
     * under way when it was turned off still wrote. Cheap: once the account is
     * known to be empty, only a preference is read.
     */
    public static void removeAllIfPresent(Context context) {
        if (!context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_PRESENT, true)) return;
        if (!hasPermission(context)) return;
        synchronized (MIRROR_LOCK) {
            // The caller read the configuration earlier; the copy may have been turned on since.
            if (!shouldRemoveWhenOff(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE))) return;
            if (ownCalendars(context.getContentResolver()).isEmpty()) setPresent(context, false);
            else removeAll(context);
        }
    }

    /** Takes the copy away if there is one; the caller holds MIRROR_LOCK. */
    private static void removeIfPresentLocked(Context context) {
        if (!hasPermission(context)) return;
        if (ownCalendars(context.getContentResolver()).isEmpty()) setPresent(context, false);
        else removeAll(context);
    }

    /**
     * The app turns the copy on or off. Off is recorded at once (before the removal and before the
     * new configuration is stored), so that a copy run under way stops writing and cleans up after itself.
     */
    public static void setEnabled(Context context, boolean enabled) {
        setDisabled(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE), !enabled);
    }

    /** Whether a worker that read "copy off" from the configuration may still take the copy away: only while the app's own switch says off too. */
    static boolean shouldRemoveWhenOff(SharedPreferences prefs) {
        return isDisabled(prefs);
    }

    static boolean isDisabled(Context context) {
        return isDisabled(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE));
    }

    static boolean isDisabled(SharedPreferences prefs) {
        return prefs.getBoolean(KEY_DISABLED, false);
    }

    static void setDisabled(SharedPreferences prefs, boolean disabled) {
        // commit(): the next read, on another thread, must see it.
        prefs.edit().putBoolean(KEY_DISABLED, disabled).commit();
    }

    private static void setPresent(Context context, boolean present) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_PRESENT, present).apply();
    }

    private static void record(Context context, int events, String error) {
        SharedPreferences.Editor e = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        // An earlier version kept the error here, in the clear: it names the user's calendars.
        e.putLong("lastRun", System.currentTimeMillis()).putInt("events", events).remove("lastError").apply();
        SecretVault vault = SecretVault.get(context);
        try {
            if (error == null) vault.remove(VAULT_ERROR);
            else vault.putString(VAULT_ERROR, error);
        } catch (VaultException ignored) {
            // The settings screen then shows the last run without its error.
        }
    }

    /** What the settings screen shows: when it last ran, how many instances, the last error. */
    public static JSONObject status(Context context) {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        JSONObject out = new JSONObject();
        try {
            out.put("permission", hasPermission(context));
            out.put("lastRun", p.getLong("lastRun", 0));
            out.put("events", p.getInt("events", 0));
            String error = SecretVault.get(context).getString(VAULT_ERROR);
            if (error != null) out.put("lastError", error);
        } catch (Exception ignored) {
            // The vault cannot be read: the status without its error.
        }
        return out;
    }
}
