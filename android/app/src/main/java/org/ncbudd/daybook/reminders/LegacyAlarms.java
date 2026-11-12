package org.ncbudd.daybook.reminders;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Version 1.0.22 renamed the Java package from pl.patrykpro.calendar to
 * org.ncbudd.daybook. The alarms the old build had set are still in
 * AlarmManager: their PendingIntents carry the old action and the old receiver
 * class, so the new code can never find (and cancel) them, and they fire into
 * nothing. This cancels them once.
 *
 * A PendingIntent is identified by request code, action, data, component and
 * categories (extras do not count), so each old one is rebuilt from those and
 * looked up with FLAG_NO_CREATE. The old build set exactly two kinds of alarm:
 * one per reminder (snoozes and travel reminders are reminders too), and the
 * widget's midnight tick.
 *
 * Reminders that are no longer stored cannot be rebuilt (the request code is
 * a hash of the reminder key); they expire as they fire.
 */
final class LegacyAlarms {
    static final String OLD_PACKAGE = "pl.patrykpro.calendar.reminders.";
    static final String OLD_REMINDER_ACTION = "pl.patrykpro.calendar.REMINDER_FIRE";
    static final String OLD_REMINDER_RECEIVER = OLD_PACKAGE + "ReminderReceiver";
    static final String OLD_TICK_ACTION = "pl.patrykpro.calendar.WIDGET_TICK";
    static final String OLD_TICK_RECEIVER = OLD_PACKAGE + "AgendaWidgetProvider";
    static final int TICK_REQUEST_CODE = 0x77;

    private static final String PREFS = "legacy_alarms";
    private static final String KEY_DONE = "legacy_alarms_cleared_v1";

    private LegacyAlarms() {}

    /** What identifies one old PendingIntent. */
    static final class Spec {
        final int requestCode;
        final String action;
        final String data;
        final String className;

        Spec(int requestCode, String action, String data, String className) {
            this.requestCode = requestCode;
            this.action = action;
            this.data = data;
            this.className = className;
        }
    }

    /**
     * Every old PendingIntent to look for: the widget tick, and one reminder
     * alarm per id (the ids the old build had scheduled, and the ids of all
     * reminders still stored: same keys, same hash).
     */
    static List<Spec> specs(Collection<Integer> scheduledIds, Collection<String> storedKeys) {
        Set<Integer> ids = new LinkedHashSet<>();
        if (scheduledIds != null) ids.addAll(scheduledIds);
        if (storedKeys != null) for (String key : storedKeys) ids.add(Reminder.idFor(key));
        List<Spec> out = new ArrayList<>();
        out.add(new Spec(TICK_REQUEST_CODE, OLD_TICK_ACTION, null, OLD_TICK_RECEIVER));
        for (int id : ids) {
            out.add(new Spec(id, OLD_REMINDER_ACTION, "calendar://reminder/" + id, OLD_REMINDER_RECEIVER));
        }
        return out;
    }

    private static Intent intentFor(Context context, Spec s) {
        Intent intent = new Intent()
            .setComponent(new ComponentName(context.getPackageName(), s.className))
            .setAction(s.action);
        if (s.data != null) intent.setData(Uri.parse(s.data));
        return intent;
    }

    /** Cancels what is found; returns how many old alarms were there. */
    static int cancelAll(Context context, List<Spec> specs) {
        AlarmManager am = context.getSystemService(AlarmManager.class);
        int found = 0;
        for (Spec s : specs) {
            try {
                // Same mutability flag the old build used, or the lookup would miss.
                PendingIntent pi = PendingIntent.getBroadcast(context, s.requestCode, intentFor(context, s),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_NO_CREATE);
                if (pi == null) continue;
                found++;
                if (am != null) am.cancel(pi);
                pi.cancel();
            } catch (RuntimeException ignored) {
            }
        }
        return found;
    }

    /**
     * Runs once per install. Call it before the reminders are scheduled again:
     * that overwrites the list of scheduled ids.
     */
    static synchronized void clearOnce(Context context) {
        Context app = context.getApplicationContext();
        SharedPreferences prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (prefs.getBoolean(KEY_DONE, false)) return;
        try {
            ReminderStore store = ReminderStore.get(app);
            List<String> keys = new ArrayList<>();
            try {
                for (Reminder r : store.allUpcoming(Long.MIN_VALUE)) keys.add(r.key);
            } catch (Exception e) {
                // Store not readable right now: the scheduled ids alone still catch most.
            }
            cancelAll(app, specs(store.getScheduledIds(), keys));
        } catch (RuntimeException e) {
            return; // try again next time
        }
        prefs.edit().putBoolean(KEY_DONE, true).apply();
    }
}
