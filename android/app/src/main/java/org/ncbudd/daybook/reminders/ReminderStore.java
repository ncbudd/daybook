package org.ncbudd.daybook.reminders;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.GregorianCalendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.ncbudd.daybook.util.Encoding;
import org.ncbudd.daybook.vault.KeyValues;
import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.SharedPrefsValues;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Persistent reminder state, shared by the app (via the plugin), the
 * background worker and the receivers.
 *
 * Reminders are stored per calendar ("set"), so the background worker can
 * refresh server calendars without touching device-only calendars that only
 * the app knows about.
 *
 * Everything that names an event or a server (the sets with their titles,
 * the sync configuration with its passwords, snoozed reminders, the last
 * worker error) is kept in the {@link SecretVault}. The preferences file
 * holds bookkeeping only. Methods that read the vault throw
 * {@link VaultException} when the Keystore fails: callers must tell "there
 * are no reminders" from "the reminders cannot be read right now".
 */
public class ReminderStore {
    private static final String PREFS = "calendar_reminders";

    private static final String VAULT_SETS = "reminders.sets";
    private static final String VAULT_CONFIG = "reminders.config";
    private static final String VAULT_EXTRA = "reminders.extra";
    private static final String VAULT_WORKER_ERROR = "reminders.workerError";

    private static final String KEY_SCHEDULED = "scheduled";
    private static final String KEY_FIRED = "firedIds";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_ZONE = "zone";
    private static final String KEY_WORKER_RUN = "workerLastRun";
    private static final String KEY_WORKER_FAILED = "workerFailed";
    private static final String KEY_WORKER_OK = "workerLastSuccess";

    /** Written in clear by versions that had no vault; moved or removed on first use. */
    private static final String LEGACY_SETS = "sets";
    private static final String LEGACY_CONFIG = "config";
    private static final String LEGACY_FIRED = "fired";
    private static final String LEGACY_WORKER_ERROR = "workerLastError";

    private static final long FIRED_RETENTION_MS = 3L * 24 * 3600 * 1000;
    /** Snoozed and test reminders are kept this long after their time, for the check after a reboot. */
    private static final long EXTRA_RETENTION_MS = 24L * 3600 * 1000;

    /**
     * One lock for the whole process. The app, the worker and the receivers
     * all read, change and write back the same values, on different threads.
     */
    private static final Object LOCK = new Object();
    private static ReminderStore instance;

    private final KeyValues prefs;
    private final SecretVault vault;

    // Decrypted copies, so that a burst of calls costs one Keystore operation.
    private boolean migrated;
    private Map<String, ReminderSet> sets;
    private List<Reminder> extras;
    private Map<String, Long> fired;
    private String configJson;
    private String workerError;
    private boolean workerErrorLoaded;
    /** When the app last handed over all its sets, in this process (one that ended took its refresh with it). */
    private long appReplacedAt;

    /** For tests; the app uses {@link #get}, because the cached copies need a single instance. */
    ReminderStore(KeyValues prefs, SecretVault vault) {
        this.prefs = prefs;
        this.vault = vault;
    }

    public static ReminderStore get(Context context) {
        synchronized (LOCK) {
            if (instance == null) instance = new ReminderStore(new SharedPrefsValues(context, PREFS), SecretVault.get(context));
            return instance;
        }
    }

    /** Moves what older versions wrote in clear into the vault, once. */
    private void migrate() throws VaultException {
        if (migrated) return;
        moveToVault(LEGACY_SETS, VAULT_SETS);
        moveToVault(LEGACY_CONFIG, VAULT_CONFIG);
        moveToVault(LEGACY_WORKER_ERROR, VAULT_WORKER_ERROR);
        migrated = true;
    }

    private void moveToVault(String legacyKey, String name) throws VaultException {
        String plain = prefs.getString(legacyKey);
        if (plain == null) return;
        // A value already in the vault is newer: an earlier run was interrupted after writing it.
        if (!vault.has(name)) vault.putString(name, plain);
        prefs.remove(legacyKey);
    }

    // ---------------------------------------------------------------------
    // Enabled flag

    public boolean isEnabled() {
        return prefs.getBoolean(KEY_ENABLED, true);
    }

    public void setEnabled(boolean enabled) {
        prefs.putBoolean(KEY_ENABLED, enabled);
    }

    // ---------------------------------------------------------------------
    // Reminder sets

    public static class ReminderSet {
        public final String source;
        public final long updatedAt;
        /** Daybook: when the background refresh began whose word this is, in whole or in part; 0 in a set all the app's. */
        final long serverAt;
        public final List<Reminder> items;

        ReminderSet(String source, long updatedAt, long serverAt, List<Reminder> items) {
            this.source = source;
            this.updatedAt = updatedAt;
            this.serverAt = serverAt;
            this.items = Collections.unmodifiableList(items);
        }
    }

    private static List<Reminder> parseItems(JSONArray arr) {
        List<Reminder> items = new ArrayList<>();
        if (arr == null) return items;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            Reminder r = o == null ? null : Reminder.fromJson(o);
            if (r != null) items.add(r);
        }
        return items;
    }

    private static JSONArray itemsJson(List<Reminder> items) throws JSONException {
        JSONArray arr = new JSONArray();
        for (Reminder r : items) arr.put(r.toJson());
        return arr;
    }

    private Map<String, ReminderSet> loadSets() throws VaultException {
        if (sets != null) return sets;
        migrate();
        Map<String, ReminderSet> out = new HashMap<>();
        String json = vault.getString(VAULT_SETS);
        if (json != null) {
            try {
                JSONObject root = new JSONObject(json);
                Iterator<String> keys = root.keys();
                while (keys.hasNext()) {
                    String calendarKey = keys.next();
                    JSONObject set = root.getJSONObject(calendarKey);
                    // One the refresh of an earlier version wrote: as of when it was written.
                    long serverAt = set.optLong("serverAt", "worker".equals(set.optString("source")) ? set.optLong("updatedAt") : 0);
                    out.put(calendarKey, new ReminderSet(set.optString("source"), set.optLong("updatedAt"), serverAt, parseItems(set.optJSONArray("items"))));
                }
            } catch (JSONException ignored) {
                // Corrupt state: start from scratch.
                out.clear();
            }
        }
        sets = out;
        return out;
    }

    private void writeSets(Map<String, ReminderSet> next) throws VaultException {
        JSONObject root = new JSONObject();
        try {
            for (Map.Entry<String, ReminderSet> e : next.entrySet()) {
                JSONObject set = new JSONObject();
                set.put("source", e.getValue().source);
                set.put("updatedAt", e.getValue().updatedAt);
                set.put("serverAt", e.getValue().serverAt);
                set.put("items", itemsJson(e.getValue().items));
                root.put(e.getKey(), set);
            }
        } catch (JSONException e) {
            return;
        }
        vault.putString(VAULT_SETS, root.toString());
        sets = next;
    }

    private static boolean same(Reminder a, Reminder b) {
        // Daybook: the persistent flag and the item can change with nothing else (another device turns it on).
        return a.at == b.at && a.floating == b.floating && a.startFloating == b.startFloating && a.start == b.start && a.allDay == b.allDay
            && a.key.equals(b.key) && a.title.equals(b.title) && a.body.equals(b.body)
            && a.persistent == b.persistent && a.task == b.task && a.readOnly == b.readOnly && a.uid.equals(b.uid) && a.calendar.equals(b.calendar);
    }

    private static boolean same(ReminderSet set, List<Reminder> items, String source, boolean server) {
        if (set == null || !set.source.equals(source) || (set.serverAt > 0) != server || set.items.size() != items.size()) return false;
        for (int i = 0; i < items.size(); i++) {
            if (!same(set.items.get(i), items.get(i))) return false;
        }
        return true;
    }

    public Map<String, ReminderSet> getSets() throws VaultException {
        synchronized (LOCK) {
            return new HashMap<>(loadSets());
        }
    }

    /** Replaces every set with the given ones (used by the app). */
    public void replaceAllSets(Map<String, List<Reminder>> incoming, String source) throws VaultException {
        replaceAllSets(incoming, source, Collections.emptyMap());
    }

    /**
     * As above; Daybook: of a calendar the background refresh read later than the app's copy of it
     * ({@code copies}), only the items changed in the app are replaced. Returns whether there was such a
     * calendar: the app then hands over everything again after its next sync.
     */
    boolean replaceAllSets(Map<String, List<Reminder>> incoming, String source, Map<String, AppCopy> copies) throws VaultException {
        synchronized (LOCK) {
            // What stays has to be in today's zone as well.
            rezone(TimeZone.getDefault());
            Map<String, ReminderSet> current = loadSets();
            Map<String, ReminderSet> next = new HashMap<>();
            long now = System.currentTimeMillis();
            boolean changed = current.size() != incoming.size();
            boolean behind = false;
            for (Map.Entry<String, List<Reminder>> e : incoming.entrySet()) {
                ReminderSet old = current.get(e.getKey());
                List<Reminder> items = e.getValue();
                AppCopy copy = copies.get(e.getKey());
                boolean kept = old != null && copy != null && copy.olderThan(old.serverAt, now);
                if (kept) {
                    behind = true;
                    List<Reminder> mixed = new ArrayList<>();
                    for (Reminder r : items) if (copy.changed.contains(r.uid)) mixed.add(r);
                    for (Reminder r : old.items) if (r.at >= now && !copy.changed.contains(r.uid)) mixed.add(r);
                    items = mixed;
                }
                items = withLate(old, items, now);
                // The app pushes its full list often and mostly unchanged; an
                // identical set is kept as it is, so nothing has to be encrypted again.
                boolean keep = same(old, items, source, kept);
                next.put(e.getKey(), keep ? old : new ReminderSet(source, now, kept ? old.serverAt : 0, new ArrayList<>(items)));
                changed |= !keep;
            }
            if (changed) writeSets(next);
            if ("app".equals(source)) appReplacedAt = now;
            if (isEnabled()) forgetGone(now);
            // Every wall-clock time in the sets was computed in today's zone, or moved to it above.
            prefs.putString(KEY_ZONE, TimeZone.getDefault().getID());
            return behind;
        }
    }

    /**
     * {@code items} after the reminders of {@code old} that came due less
     * than {@link ReminderScheduler#MISSED_AFTER_BOOT_MS} ago, have not been
     * shown and are not among them. The app and the worker list reminders from
     * now on, and an alarm the system delivers late (Doze, an inexact alarm)
     * has to find its reminder still there, under the key it was set with; so
     * does the check after a boot, which may come after either of them.
     */
    private List<Reminder> withLate(ReminderSet old, List<Reminder> items, long now) {
        if (old == null) return items;
        Map<String, Long> fired = loadFired();
        List<Reminder> late = new ArrayList<>();
        Set<String> keys = null;
        for (Reminder r : old.items) {
            if (r.at >= now || r.at < now - ReminderScheduler.MISSED_AFTER_BOOT_MS || shown(fired, r, now)) continue;
            if (keys == null) {
                keys = new HashSet<>();
                for (Reminder i : items) keys.add(i.key);
            }
            if (!keys.contains(r.key)) late.add(r);
        }
        if (late.isEmpty()) return items;
        late.addAll(items);
        return late;
    }

    /** Replaces one calendar's set (used by the background worker). */
    public void replaceSet(String calendarKey, List<Reminder> items, String source) throws VaultException {
        replaceSet(calendarKey, items, source, Collections.emptySet(), Long.MAX_VALUE);
    }

    /**
     * As above; Daybook: the reminders of the items in {@code waiting} (UIDs whose changes the app has not
     * sent yet) stay as they are, since the server does not know those changes. A set the app wrote after
     * {@code since}, when the refresh began, is newer than what was downloaded and stays whole: false then.
     */
    boolean replaceSet(String calendarKey, List<Reminder> items, String source, Set<String> waiting, long since) throws VaultException {
        synchronized (LOCK) {
            rezone(TimeZone.getDefault());
            Map<String, ReminderSet> current = loadSets();
            if (appWroteAfter(calendarKey, since)) return false;
            ReminderSet old = current.get(calendarKey);
            long now = System.currentTimeMillis();
            if (!waiting.isEmpty()) {
                List<Reminder> next = new ArrayList<>();
                for (Reminder r : items) if (!waiting.contains(r.uid)) next.add(r);
                if (old != null) for (Reminder r : old.items) if (r.at >= now && waiting.contains(r.uid)) next.add(r);
                items = next;
            }
            items = withLate(old, items, now);
            boolean server = "worker".equals(source);
            if (same(old, items, source, server)) return true;
            Map<String, ReminderSet> next = new HashMap<>(current);
            next.put(calendarKey, new ReminderSet(source, now, server ? Math.min(now, since) : 0, new ArrayList<>(items)));
            writeSets(next);
            // Opened again elsewhere after a mistaken Done here, a task reminds again although the app was never opened.
            if (server && isEnabled()) forgetGone(now);
            return true;
        }
    }

    /**
     * Daybook: as above; what names the set then stored ({@link #refreshStamp}), or null when the app's was kept.
     * Both under one lock: another refresh may be writing too.
     */
    String replaceSetStamped(String calendarKey, List<Reminder> items, String source, Set<String> waiting, long since) throws VaultException {
        synchronized (LOCK) {
            return replaceSet(calendarKey, items, source, waiting, since) ? refreshStamp(calendarKey) : null;
        }
    }

    /** Daybook: names the calendar's set as a background refresh wrote it; null when there is none, or the app wrote it. */
    String refreshStamp(String calendarKey) throws VaultException {
        synchronized (LOCK) {
            ReminderSet set = loadSets().get(calendarKey);
            return set == null || !"worker".equals(set.source) ? null : set.updatedAt + "|" + set.serverAt;
        }
    }

    /** Whether the app wrote the calendar's set after {@code since}, or handed over its sets without it (it was removed). */
    boolean appWroteAfter(String calendarKey, long since) throws VaultException {
        synchronized (LOCK) {
            ReminderSet set = loadSets().get(calendarKey);
            return set == null ? appReplacedAt > since : "app".equals(set.source) && set.updatedAt > since;
        }
    }

    /** Every reminder at or after {@code from}, de-duplicated by key, sorted by time. */
    public List<Reminder> allUpcoming(long from) throws VaultException {
        synchronized (LOCK) {
            Map<String, Reminder> byKey = new HashMap<>();
            for (ReminderSet set : loadSets().values()) {
                for (Reminder r : set.items) {
                    if (r.at >= from) byKey.put(r.key, r);
                }
            }
            for (Reminder r : loadExtras()) {
                if (r.at >= from) byKey.put(r.key, r);
            }
            List<Reminder> list = new ArrayList<>(byKey.values());
            Collections.sort(list, (a, b) -> a.at != b.at ? Long.compare(a.at, b.at) : a.key.compareTo(b.key));
            return list;
        }
    }

    /** The first {@code limit} of {@link #allUpcoming} that have not been shown yet. */
    public List<Reminder> nextUnfired(long from, int limit) throws VaultException {
        synchronized (LOCK) {
            List<Reminder> out = new ArrayList<>();
            Map<String, Long> shown = loadFired();
            long now = System.currentTimeMillis();
            for (Reminder r : allUpcoming(from)) {
                if (out.size() >= limit) break;
                if (!shown(shown, r, now)) out.add(r);
            }
            return out;
        }
    }

    /** The reminder with this key, or null when no set holds it any more. */
    public Reminder find(String key) throws VaultException {
        synchronized (LOCK) {
            for (ReminderSet set : loadSets().values()) {
                for (Reminder r : set.items) {
                    if (r.key.equals(key)) return r;
                }
            }
            for (Reminder r : loadExtras()) {
                if (r.key.equals(key)) return r;
            }
            return null;
        }
    }

    /** Reminders whose time lies in [from, to) and that have not fired yet, oldest first. */
    public List<Reminder> missedBetween(long from, long to) throws VaultException {
        synchronized (LOCK) {
            List<Reminder> out = new ArrayList<>();
            Map<String, Long> shown = loadFired();
            for (Reminder r : allUpcoming(from)) {
                if (r.at < to && !shown(shown, r, to)) out.add(r);
            }
            return out;
        }
    }

    // ---------------------------------------------------------------------
    // Extra reminders (snooze, test): not part of any calendar's set, so a
    // push from the app does not remove them, and they survive a reboot.

    private List<Reminder> loadExtras() throws VaultException {
        if (extras != null) return extras;
        migrate();
        List<Reminder> out = new ArrayList<>();
        String json = vault.getString(VAULT_EXTRA);
        if (json != null) {
            try {
                out = parseItems(new JSONArray(json));
            } catch (JSONException ignored) {
            }
        }
        extras = out;
        return out;
    }

    /** Daybook: the snoozed reminders still to come that say which item they are about. */
    List<Reminder> snoozed(long now) throws VaultException {
        synchronized (LOCK) {
            List<Reminder> out = new ArrayList<>();
            for (Reminder r : loadExtras()) if (r.at > now && itemKey(r) != null) out.add(r);
            return out;
        }
    }

    /** Daybook: forgets the snoozed reminders with these keys (their items were dealt with). */
    void removeExtras(Set<String> keys) throws VaultException {
        synchronized (LOCK) {
            List<Reminder> next = new ArrayList<>();
            for (Reminder r : loadExtras()) if (!keys.contains(r.key)) next.add(r);
            if (next.size() == loadExtras().size()) return;
            writeExtras(next);
        }
    }

    private void writeExtras(List<Reminder> next) throws VaultException {
        try {
            vault.putString(VAULT_EXTRA, itemsJson(next).toString());
        } catch (JSONException e) {
            return;
        }
        extras = next;
    }

    /**
     * Adds a snoozed or test reminder; a snooze takes the place of an earlier one of the same item (pressed twice, it
     * rings once). The second press may find neither the reminder nor its notification any more and bring no text: the
     * earlier copy then gives its own.
     */
    public void addExtra(Reminder reminder) throws VaultException {
        synchronized (LOCK) {
            long oldest = System.currentTimeMillis() - EXTRA_RETENTION_MS;
            List<Reminder> next = new ArrayList<>();
            for (Reminder r : loadExtras()) {
                if (r.at < oldest || r.key.equals(reminder.key)) continue;
                if (Reminder.isSnooze(r.key) && Reminder.isSnooze(reminder.key) && r.noticeId() == reminder.noticeId()) {
                    if (reminder.title.isEmpty() && reminder.uid.isEmpty()) reminder = r.snoozed(reminder.key, reminder.at);
                    continue;
                }
                next.add(r);
            }
            next.add(reminder);
            writeExtras(next);
        }
    }

    // ---------------------------------------------------------------------
    // Time zone

    /** The instant at which a clock in {@code to} shows what a clock in {@code from} shows at {@code millis}. */
    public static long sameWallClock(long millis, TimeZone from, TimeZone to) {
        Calendar a = new GregorianCalendar(from, Locale.ROOT);
        a.setTimeInMillis(millis);
        Calendar b = new GregorianCalendar(to, Locale.ROOT);
        b.clear();
        b.set(a.get(Calendar.YEAR), a.get(Calendar.MONTH), a.get(Calendar.DAY_OF_MONTH), a.get(Calendar.HOUR_OF_DAY), a.get(Calendar.MINUTE), a.get(Calendar.SECOND));
        b.set(Calendar.MILLISECOND, a.get(Calendar.MILLISECOND));
        return b.getTimeInMillis();
    }

    /**
     * Daybook: a time worked out in the zone {@code fromZone} (an id), as it
     * reads in {@code to}: the same wall-clock time when it is {@code floating}
     * (no zone of its own), else unchanged, as also when the zone is not known.
     */
    public static long inZone(long millis, boolean floating, String fromZone, TimeZone to) {
        if (!floating || millis == Reminder.NO_START || fromZone == null || fromZone.isEmpty() || fromZone.equals(to.getID())) return millis;
        return sameWallClock(millis, TimeZone.getTimeZone(fromZone), to);
    }

    /**
     * Moves reminders that follow the wall clock (all-day events, times
     * without a zone) to the given zone, if the stored ones were computed in
     * another. A reminder for an all-day event at 9:00 has to stay at 9:00
     * local time after a flight. Returns true when a zone change was applied.
     *
     * Only reminders marked as floating are moved, and the times of items that
     * are (a snoozed copy rings at a set moment, but is about the same day);
     * the others name instants, which a zone does not change.
     */
    public boolean rezone(TimeZone zone) throws VaultException {
        synchronized (LOCK) {
            String stored = prefs.getString(KEY_ZONE);
            if (zone.getID().equals(stored)) return false;
            if (stored != null) {
                TimeZone from = TimeZone.getTimeZone(stored);
                Map<String, ReminderSet> next = new HashMap<>();
                boolean changed = false;
                for (Map.Entry<String, ReminderSet> e : loadSets().entrySet()) {
                    List<Reminder> items = new ArrayList<>();
                    boolean moved = false;
                    for (Reminder r : e.getValue().items) {
                        Reminder shifted = inZone(r, from, zone);
                        moved |= shifted != r;
                        items.add(shifted);
                    }
                    next.put(e.getKey(), moved ? new ReminderSet(e.getValue().source, e.getValue().updatedAt, e.getValue().serverAt, items) : e.getValue());
                    changed |= moved;
                }
                // Read before anything is written, and the zone noted right after the sets: a key store that fails in
                // between must not have them moved a second time.
                List<Reminder> copies = new ArrayList<>();
                for (Reminder r : loadExtras()) copies.add(inZone(r, from, zone));
                if (changed) writeSets(next);
                prefs.putString(KEY_ZONE, zone.getID());
                if (!copies.equals(loadExtras())) writeExtras(copies);
                return true;
            }
            prefs.putString(KEY_ZONE, zone.getID());
            return false;
        }
    }

    /** The reminder as set in {@code to}: its trigger and its item's time each move if they are times on the clock. */
    private static Reminder inZone(Reminder r, TimeZone from, TimeZone to) {
        return r.moved(r.floating ? sameWallClock(r.at, from, to) : r.at, r.startFloating && r.hasStart() ? sameWallClock(r.start, from, to) : r.start);
    }

    // ---------------------------------------------------------------------
    // Scheduled ids (so stale alarms can be cancelled)

    public List<Integer> getScheduledIds() {
        synchronized (LOCK) {
            List<Integer> ids = new ArrayList<>();
            String json = prefs.getString(KEY_SCHEDULED);
            if (json == null) return ids;
            try {
                JSONArray arr = new JSONArray(json);
                for (int i = 0; i < arr.length(); i++) ids.add(arr.getInt(i));
            } catch (JSONException ignored) {
            }
            return ids;
        }
    }

    public void setScheduledIds(List<Integer> ids) {
        synchronized (LOCK) {
            JSONArray arr = new JSONArray();
            for (Integer id : ids) arr.put(id.intValue());
            prefs.putString(KEY_SCHEDULED, arr.toString());
        }
    }

    // ---------------------------------------------------------------------
    // Fired reminders (avoid showing the same reminder twice)

    /**
     * What a fired reminder is remembered by. Keys contain the address of the
     * calendar server, so the preferences file gets a digest of the key instead.
     */
    static String firedId(String key) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8));
            return Encoding.hex(digest).substring(0, 32);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private Map<String, Long> loadFired() {
        if (fired != null) return fired;
        Map<String, Long> out = new HashMap<>();
        boolean legacy = prefs.getString(LEGACY_FIRED) != null;
        try {
            // The old map was keyed by the reminder keys themselves.
            JSONObject stored = new JSONObject(legacy ? prefs.getString(LEGACY_FIRED) : orEmpty(prefs.getString(KEY_FIRED)));
            Iterator<String> keys = stored.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                out.put(legacy ? firedId(k) : k, stored.optLong(k));
            }
        } catch (JSONException ignored) {
        }
        fired = out;
        if (legacy) {
            writeFired();
            prefs.remove(LEGACY_FIRED);
        }
        return out;
    }

    private static String orEmpty(String json) {
        return json == null ? "{}" : json;
    }

    private void writeFired() {
        prefs.putString(KEY_FIRED, new JSONObject(fired).toString());
    }

    public boolean wasFired(String key) {
        synchronized (LOCK) {
            return loadFired().containsKey(firedId(key));
        }
    }

    /** Whether the reminder was shown, as of {@code now}: see {@link #shown}. */
    public boolean wasFired(Reminder r, long now) {
        synchronized (LOCK) {
            return shown(loadFired(), r, now);
        }
    }

    /** "item|time|offset", the app's key of a reminder since it carries the item's time. */
    private static final Pattern WITH_TIME = Pattern.compile("(.*)\\|(-?\\d+)\\|(-?\\d+)", Pattern.DOTALL);

    /**
     * The key earlier versions of the app gave the same reminder of an event
     * ("item|offset", without the item's time), or null for a key of another
     * form. Keys of the worker and of tasks are of that form too and never had
     * the shorter one; theirs is simply never found among the fired.
     */
    static String earlierKey(String key) {
        Matcher m = WITH_TIME.matcher(key);
        return m.matches() ? m.group(1) + "|" + m.group(3) : null;
    }

    /**
     * Whether a reminder was shown: under its key, or, once its time has
     * passed, under the key an earlier version gave it, so a reminder shown
     * before the keys changed does not fire again as a late one. Only then: a
     * reminder still to come under a new key is that of a moved event.
     * Scheduling and firing ask the same, or an alarm left unshown would be set
     * again at once.
     */
    private static boolean shown(Map<String, Long> fired, Reminder r, long now) {
        if (fired.containsKey(firedId(r.key))) return true;
        String item = itemKey(r);
        if (item != null && fired.containsKey(firedId(item))) return true;
        if (r.at > now) return false;
        String earlier = earlierKey(r.key);
        return earlier != null && fired.containsKey(firedId(earlier));
    }

    /**
     * Daybook: what a reminder is, whoever made it: the app and the worker key the same one differently,
     * and each replaces the other's set. Null when it does not say which item it is about.
     */
    static String itemKey(Reminder r) {
        if (r.uid.isEmpty() || r.calendar.isEmpty() || !r.hasStart()) return null;
        return "item|" + r.calendar + "|" + r.uid + "|" + r.start + "|" + r.at;
    }

    /** Marks a reminder shown, under its key and as the item's reminder at that time. */
    public void markFired(Reminder r) {
        markFired(r.key, itemKey(r));
    }

    public void markFired(String key) {
        markFired(key, null);
    }

    private void markFired(String key, String itemKey) {
        synchronized (LOCK) {
            Map<String, Long> all = loadFired();
            long now = System.currentTimeMillis();
            all.put(firedId(key), now);
            if (itemKey != null) all.put(firedId(itemKey), now);
            // Forget entries older than 3 days to keep the map small.
            Iterator<Map.Entry<String, Long>> it = all.entrySet().iterator();
            while (it.hasNext()) {
                if (now - it.next().getValue() >= FIRED_RETENTION_MS) it.remove();
            }
            writeFired();
        }
    }

    /**
     * Daybook: marks as shown every reminder still to come of the item a
     * notification (under {@code key}) is about, so that a later offset of an
     * item the user dismissed or marked done does not put it back on screen.
     * Reminders of the item are those under the same notification id, and,
     * with a {@code uid}, those of the same calendar, UID and item time (the
     * app and the background refresh key them differently). Each is
     * remembered until after its own time. Returns how many were marked.
     */
    public int markItemFired(String key, String uid, String calendar, long start, long now) throws VaultException {
        synchronized (LOCK) {
            int notice = Reminder.noticeIdFor(key);
            boolean byItem = uid != null && !uid.isEmpty() && calendar != null && !calendar.isEmpty() && start != Reminder.NO_START;
            Map<String, Long> all = loadFired();
            int marked = 0;
            // Also those missed while the phone was off, which the check after a boot would still show.
            for (Reminder r : allUpcoming(now - ReminderScheduler.MISSED_AFTER_BOOT_MS)) {
                boolean same = r.noticeId() == notice || (byItem && uid.equals(r.uid) && calendar.equals(r.calendar) && r.start == start);
                if (!same) continue;
                // Kept past its own time: a reminder weeks ahead must still be found shown then.
                all.put(firedId(r.key), Math.max(now, r.at));
                String item = itemKey(r);
                if (item != null) all.put(firedId(item), Math.max(now, r.at));
                marked++;
            }
            if (marked > 0) writeFired();
            return marked;
        }
    }

    /**
     * Daybook: forgets the marks {@link #markItemFired} made ahead of time for reminders nothing holds any more:
     * their item is done, deleted or moved. A task opened again, or a deletion undone, then reminds as before.
     */
    private void forgetGone(long now) throws VaultException {
        Map<String, Long> all = loadFired();
        Set<String> held = null;
        boolean changed = false;
        Iterator<Map.Entry<String, Long>> it = all.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> mark = it.next();
            if (mark.getValue() <= now) continue;
            if (held == null) {
                held = new HashSet<>();
                for (Reminder r : allUpcoming(now)) {
                    held.add(firedId(r.key));
                    String item = itemKey(r);
                    if (item != null) held.add(firedId(item));
                }
            }
            if (held.contains(mark.getKey())) continue;
            it.remove();
            changed = true;
        }
        if (changed) writeFired();
    }

    // ---------------------------------------------------------------------
    // Background sync configuration (CalDAV addresses, user names and passwords)

    public JSONObject getConfig() throws VaultException {
        synchronized (LOCK) {
            if (configJson == null) {
                migrate();
                configJson = orEmpty(vault.getString(VAULT_CONFIG));
            }
            try {
                return new JSONObject(configJson);
            } catch (JSONException e) {
                return new JSONObject();
            }
        }
    }

    public void setConfig(JSONObject config) throws VaultException {
        synchronized (LOCK) {
            migrate();
            String json = config.toString();
            // The app sends the configuration on every start; an unchanged one is not encrypted again.
            if (json.equals(configJson) && vault.has(VAULT_CONFIG)) return;
            vault.putString(VAULT_CONFIG, json);
            configJson = json;
        }
    }

    // ---------------------------------------------------------------------
    // Worker diagnostics

    /** Records a run of the background worker; {@code error} is null when it went well. */
    public void recordWorkerRun(String error) {
        synchronized (LOCK) {
            long now = System.currentTimeMillis();
            prefs.putLong(KEY_WORKER_RUN, now);
            prefs.putBoolean(KEY_WORKER_FAILED, error != null);
            if (error == null) prefs.putLong(KEY_WORKER_OK, now);
            // The text names calendars, so it goes into the vault. If that fails the
            // flag above still says that the run went wrong.
            workerError = null;
            workerErrorLoaded = true;
            try {
                migrate();
                if (error == null) {
                    vault.remove(VAULT_WORKER_ERROR);
                } else {
                    vault.putString(VAULT_WORKER_ERROR, error);
                    workerError = error;
                }
            } catch (VaultException ignored) {
                vault.remove(VAULT_WORKER_ERROR);
            }
        }
    }

    public long getWorkerLastRun() {
        return prefs.getLong(KEY_WORKER_RUN, 0);
    }

    public long getWorkerLastSuccess() {
        return prefs.getLong(KEY_WORKER_OK, 0);
    }

    /** The error of the last run: null when it went well, an empty text when it failed but the details cannot be read. */
    public String getWorkerLastError() {
        synchronized (LOCK) {
            if (!workerErrorLoaded) {
                try {
                    migrate();
                    workerError = vault.getString(VAULT_WORKER_ERROR);
                    workerErrorLoaded = true;
                } catch (VaultException ignored) {
                }
            }
            if (workerError != null) return workerError;
            return prefs.getBoolean(KEY_WORKER_FAILED, false) ? "" : null;
        }
    }
}
