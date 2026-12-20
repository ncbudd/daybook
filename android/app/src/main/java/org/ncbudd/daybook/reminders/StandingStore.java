package org.ncbudd.daybook.reminders;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Daybook: the persistent notifications on screen (src/lib/persistent.ts).
 *
 * One record per notification (per item: {@link Reminder#noticeId}), with the
 * reminder it shows, so that it can be put back after a swipe, a restart or an
 * update. A record goes when its item is dealt with: Done or Dismiss on the
 * notification, the app finding the task done or the event gone
 * ({@code RemindersPlugin.clearStanding}), or the background refresh reading
 * that from the server ({@link ReminderSyncWorker}). Each record has a nonce,
 * which only marks a notification as a persistent one (ReminderNotifier.show); Done does not carry
 * it: its receiver is not exported and its intent is immutable, so only our own notification can ask.
 *
 * Titles name events, so the records live in the {@link SecretVault}.
 */
public final class StandingStore {
    private static final String VAULT_NAME = "reminders.standing";
    /** More would be a calendar flooding the shade; the oldest go first. */
    static final int MAX_RECORDS = 50;
    private static final Object LOCK = new Object();
    private static final SecureRandom RANDOM = new SecureRandom();

    /** What is kept of one persistent notification. */
    public static final class Record {
        public final Reminder reminder;
        public final long shownAt;
        public final String nonce;
        /**
         * Daybook: the device's time zone when the reminder was stored. A
         * floating item time (no zone of its own) was worked out in it, and
         * reads as the same wall-clock time in another ({@link #currentStart}).
         * Empty for a record of an earlier version.
         */
        public final String zone;

        Record(Reminder reminder, long shownAt, String nonce) {
            this(reminder, shownAt, nonce, "");
        }

        Record(Reminder reminder, long shownAt, String nonce, String zone) {
            this.reminder = reminder;
            this.shownAt = shownAt;
            this.nonce = nonce;
            this.zone = zone == null ? "" : zone;
        }

        /** The item's time as the device reads it now: a floating one moved to today's time zone. */
        public long currentStart() {
            return ReminderStore.inZone(reminder.start, reminder.startFloating, zone, TimeZone.getDefault());
        }

        /**
         * The reminder with its item time read in today's time zone, for posting it again: Done on
         * the notification carries that time, and the task's floating DUE reads as it now does.
         */
        public Reminder reminderNow() {
            return reminder.moved(reminder.at, currentStart());
        }

        /** As standingToken() in src/lib/persistent.ts: an event by its UID, a task by UID and due time. */
        public String token() {
            return StandingStore.token(reminder.uid, reminder.task, currentStart());
        }

        JSONObject toJson() throws JSONException {
            JSONObject o = new JSONObject();
            o.put("reminder", reminder.toJson());
            o.put("shownAt", shownAt);
            o.put("nonce", nonce);
            if (!zone.isEmpty()) o.put("zone", zone);
            return o;
        }

        static Record fromJson(JSONObject o) {
            JSONObject r = o.optJSONObject("reminder");
            Reminder reminder = r == null ? null : Reminder.fromJson(r);
            String nonce = o.optString("nonce", "");
            if (reminder == null || !reminder.standing() || nonce.isEmpty()) return null;
            return new Record(reminder, o.optLong("shownAt"), nonce, o.optString("zone", ""));
        }
    }

    public static String token(String uid, boolean task, long start) {
        return task && start != Reminder.NO_START ? uid + "|" + start : uid;
    }

    interface Storage {
        String read() throws VaultException;

        void write(String value) throws VaultException;
    }

    private final Storage storage;
    private static StandingStore instance;

    StandingStore(Storage storage) {
        this.storage = storage;
    }

    public static StandingStore get(Context context) {
        synchronized (LOCK) {
            if (instance == null) {
                SecretVault vault = SecretVault.get(context.getApplicationContext());
                instance = new StandingStore(new Storage() {
                    @Override
                    public String read() throws VaultException {
                        return vault.getString(VAULT_NAME);
                    }

                    @Override
                    public void write(String value) throws VaultException {
                        if (value == null) vault.remove(VAULT_NAME);
                        else vault.putString(VAULT_NAME, value);
                    }
                });
            }
            return instance;
        }
    }

    private Map<Integer, Record> load() throws VaultException {
        Map<Integer, Record> out = new LinkedHashMap<>();
        String text = storage.read();
        if (text == null || text.isEmpty()) return out;
        try {
            JSONArray arr = new JSONArray(text);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                Record r = o == null ? null : Record.fromJson(o);
                if (r != null) out.put(r.reminder.noticeId(), r);
            }
        } catch (JSONException e) {
            // A damaged value: nothing to put back.
        }
        return out;
    }

    private void save(Map<Integer, Record> records) throws VaultException {
        if (records.isEmpty()) {
            storage.write(null);
            return;
        }
        JSONArray arr = new JSONArray();
        try {
            for (Record r : records.values()) arr.put(r.toJson());
        } catch (JSONException e) {
            return;
        }
        storage.write(arr.toString());
    }

    /**
     * Keeps (or replaces) the record of a persistent notification just shown;
     * returns its nonce. A record of the same item under another key (the app
     * and the background refresh key reminders differently) is replaced, and
     * goes to {@code replaced} for its notification to be taken down.
     */
    public String put(Reminder reminder, long now, List<Record> replaced) throws VaultException {
        synchronized (LOCK) {
            Map<Integer, Record> records = load();
            String token = token(reminder.uid, reminder.task, reminder.start);
            for (Record other : new ArrayList<>(records.values())) {
                if (other.reminder.noticeId() != reminder.noticeId() && other.reminder.calendar.equals(reminder.calendar) && other.token().equals(token)) {
                    records.remove(other.reminder.noticeId());
                    if (replaced != null) replaced.add(other);
                }
            }
            Record before = records.remove(reminder.noticeId());
            String nonce = before != null ? before.nonce : newNonce();
            records.put(reminder.noticeId(), new Record(reminder, before != null ? before.shownAt : now, nonce, TimeZone.getDefault().getID()));
            while (records.size() > MAX_RECORDS) records.remove(records.keySet().iterator().next());
            save(records);
            return nonce;
        }
    }

    public Record find(int noticeId) throws VaultException {
        synchronized (LOCK) {
            return load().get(noticeId);
        }
    }

    public List<Record> all() throws VaultException {
        synchronized (LOCK) {
            return Collections.unmodifiableList(new ArrayList<>(load().values()));
        }
    }

    /** Removes a record; true when there was one. */
    public boolean remove(int noticeId) throws VaultException {
        synchronized (LOCK) {
            Map<Integer, Record> records = load();
            if (records.remove(noticeId) == null) return false;
            save(records);
            return true;
        }
    }

    /** Which records to drop, decided per record. */
    public interface Judge {
        boolean dealtWith(Record record);
    }

    /** Removes the records {@code judge} finds dealt with; returns them (their notifications are the caller's to take down). */
    public List<Record> removeWhere(Judge judge) throws VaultException {
        synchronized (LOCK) {
            Map<Integer, Record> records = load();
            List<Record> gone = new ArrayList<>();
            for (Record r : new ArrayList<>(records.values())) {
                if (judge.dealtWith(r)) {
                    records.remove(r.reminder.noticeId());
                    gone.add(r);
                }
            }
            if (!gone.isEmpty()) save(records);
            return gone;
        }
    }

    public void clear() throws VaultException {
        synchronized (LOCK) {
            storage.write(null);
        }
    }

    private static String newNonce() {
        byte[] b = new byte[16];
        RANDOM.nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }
}
