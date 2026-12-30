package org.ncbudd.daybook.reminders;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;

import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Daybook: tasks marked done on a notification that the phone could not
 * complete itself (kept on the device, or a rule only the app knows). The app
 * reads them the next time it runs (RemindersPlugin.takePendingDone, {@link #peek}) and
 * acknowledges each one it has dealt with (RemindersPlugin.ackPendingDone,
 * {@link #ack}). An entry stays until it is acknowledged, so a Done is not lost
 * when the app dies, or cannot find the task yet, while working through them.
 * Only an entry older than {@link #KEEP_MS} (a task that never turned up) goes
 * without one.
 */
final class PendingDone {
    private static final String VAULT_NAME = "reminders.pendingDone";
    static final int MAX = 50;
    /** How long an entry the app never acknowledged is kept. */
    static final long KEEP_MS = 14L * 24 * 3600 * 1000;
    private static final Object LOCK = new Object();

    private PendingDone() {}

    /** Queues a Done for the app; false when it could not be stored (the caller keeps it some other way). */
    static boolean add(Context context, String calendar, String uid, long due, boolean floating, String zone) {
        try {
            return add(SecretVault.get(context), calendar, uid, due, floating, zone, System.currentTimeMillis()) != null;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /**
     * Queues a Done; returns the entry's id (that of the entry already queued
     * for the same task and due time), or null when the vault failed.
     * {@code floating} and {@code zone}: the due time follows the wall clock
     * and was worked out in {@code zone} ({@link #peek} moves it to today's).
     */
    static String add(SecretVault vault, String calendar, String uid, long due, boolean floating, String zone, long now) {
        synchronized (LOCK) {
            try {
                JSONArray arr = read(vault);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null && calendar.equals(o.optString("cal")) && uid.equals(o.optString("uid")) && due == o.optLong("due", Reminder.NO_START)) {
                        // Tapped twice, or handed over again: one entry is enough.
                        return o.optString("id");
                    }
                }
                String id = UUID.randomUUID().toString();
                JSONObject o = new JSONObject().put("id", id).put("cal", calendar).put("uid", uid).put("addedAt", now);
                if (due != Reminder.NO_START) o.put("due", due);
                if (floating && zone != null && !zone.isEmpty()) o.put("floating", true).put("zone", zone);
                arr.put(o);
                while (arr.length() > MAX) arr.remove(0);
                vault.putString(VAULT_NAME, arr.toString());
                return id;
            } catch (VaultException | JSONException e) {
                return null;
            }
        }
    }

    /** Everything waiting, left in place: each {id, cal, uid, addedAt, due?}. */
    static JSONArray peek(Context context) {
        try {
            return peek(SecretVault.get(context), System.currentTimeMillis(), TimeZone.getDefault());
        } catch (RuntimeException e) {
            return new JSONArray();
        }
    }

    /**
     * As above. Entries past {@link #KEEP_MS} are dropped, an entry of an
     * earlier version gets an id, and a floating due time is given as the
     * same wall-clock time in {@code zone}, the zone the app reads the task in.
     */
    static JSONArray peek(SecretVault vault, long now, TimeZone zone) {
        synchronized (LOCK) {
            JSONArray out = new JSONArray();
            try {
                JSONArray arr = read(vault);
                JSONArray kept = new JSONArray();
                boolean changed = false;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null || o.optString("cal").isEmpty() || o.optString("uid").isEmpty()) {
                        changed = true;
                        continue;
                    }
                    if (!o.has("addedAt")) {
                        o.put("addedAt", now);
                        changed = true;
                    } else if (now - o.optLong("addedAt") > KEEP_MS) {
                        changed = true;
                        continue;
                    }
                    if (o.optString("id").isEmpty()) {
                        o.put("id", UUID.randomUUID().toString());
                        changed = true;
                    }
                    kept.put(o);
                    JSONObject item = new JSONObject().put("id", o.getString("id")).put("cal", o.getString("cal")).put("uid", o.getString("uid"));
                    // When it was tapped: the app waits for a sync since then before it takes another date for "done already".
                    item.put("addedAt", o.getLong("addedAt"));
                    if (o.has("due")) {
                        long due = o.optLong("due");
                        if (o.optBoolean("floating", false)) due = ReminderStore.inZone(due, true, o.optString("zone"), zone);
                        item.put("due", due);
                    }
                    out.put(item);
                }
                if (changed) write(vault, kept);
            } catch (VaultException | JSONException e) {
                // Nothing readable now; the entries stay for the next time.
            }
            return out;
        }
    }

    /** Removes the entries with these ids; unknown ids are ignored. Returns how many went. */
    static int ack(Context context, Collection<String> ids) {
        try {
            return ack(SecretVault.get(context), ids);
        } catch (RuntimeException e) {
            return 0;
        }
    }

    static int ack(SecretVault vault, Collection<String> ids) {
        if (ids == null || ids.isEmpty()) return 0;
        Set<String> gone = new HashSet<>(ids);
        synchronized (LOCK) {
            try {
                JSONArray arr = read(vault);
                JSONArray kept = new JSONArray();
                int removed = 0;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null && gone.contains(o.optString("id"))) removed++;
                    else if (o != null) kept.put(o);
                }
                if (removed > 0) write(vault, kept);
                return removed;
            } catch (VaultException e) {
                return 0;
            }
        }
    }

    private static JSONArray read(SecretVault vault) throws VaultException {
        String text = vault.getString(VAULT_NAME);
        try {
            return text == null ? new JSONArray() : new JSONArray(text);
        } catch (JSONException e) {
            // A damaged value cannot be read back; a new Done starts the list again.
            return new JSONArray();
        }
    }

    private static void write(SecretVault vault, JSONArray arr) throws VaultException {
        if (arr.length() == 0) vault.remove(VAULT_NAME);
        else vault.putString(VAULT_NAME, arr.toString());
    }
}
