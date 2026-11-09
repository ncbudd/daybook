package pl.patrykpro.calendar.reminders;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import pl.patrykpro.calendar.vault.SecretVault;
import pl.patrykpro.calendar.vault.VaultException;

/**
 * Daybook: tasks marked done on a notification that the phone could not
 * complete itself (repeating, kept on the device). The app takes them the
 * next time it runs (RemindersPlugin.takePendingDone) and marks them done.
 */
final class PendingDone {
    private static final String VAULT_NAME = "reminders.pendingDone";
    private static final int MAX = 50;
    private static final Object LOCK = new Object();

    private PendingDone() {}

    static void add(Context context, String calendar, String uid, long due) {
        synchronized (LOCK) {
            try {
                SecretVault vault = SecretVault.get(context);
                String text = vault.getString(VAULT_NAME);
                JSONArray arr = text == null ? new JSONArray() : new JSONArray(text);
                JSONObject o = new JSONObject().put("cal", calendar).put("uid", uid);
                if (due != Reminder.NO_START) o.put("due", due);
                arr.put(o);
                while (arr.length() > MAX) arr.remove(0);
                vault.putString(VAULT_NAME, arr.toString());
            } catch (VaultException | JSONException ignored) {
                // Lost: the task stays open, as if Done had not been tapped.
            }
        }
    }

    /** Everything waiting, and the list emptied. */
    static JSONArray take(Context context) {
        synchronized (LOCK) {
            try {
                SecretVault vault = SecretVault.get(context);
                String text = vault.getString(VAULT_NAME);
                vault.remove(VAULT_NAME);
                return text == null ? new JSONArray() : new JSONArray(text);
            } catch (VaultException | JSONException e) {
                return new JSONArray();
            }
        }
    }
}
