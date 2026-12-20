package org.ncbudd.daybook.reminders;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import org.ncbudd.daybook.vault.VaultException;

/** Fires a reminder alarm, or snoozes or dismisses a shown reminder. */
public class ReminderReceiver extends BroadcastReceiver {
    private static final String TAG = "CalendarReminders";
    /** An alarm this far ahead of the stored time belongs to a reminder that was moved after the alarm was set. */
    private static final long EARLY_MS = 60 * 1000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        final String key = intent.getStringExtra("key");
        if (key == null) return;
        final Context app = context.getApplicationContext();
        final String action = intent.getAction();

        if (ReminderNotifier.ACTION_DISMISS.equals(action)) {
            ReminderNotifier.cancel(app, key);
            // Daybook: a persistent event's Dismiss is what deals with it; the vault is read off the main thread.
            final PendingResult dismissing = goAsync();
            new Thread(() -> {
                try {
                    StandingStore store = StandingStore.get(app);
                    StandingStore.Record record = store.find(Reminder.noticeIdFor(key));
                    if (record != null && store.remove(Reminder.noticeIdFor(key))) {
                        // Daybook: dismissed for good: the event's later reminders do not bring it back.
                        Reminder r = record.reminder;
                        ReminderStore.get(app).markItemFired(key, r.uid, r.calendar, record.currentStart(), System.currentTimeMillis());
                    }
                } catch (VaultException | RuntimeException ignored) {
                } finally {
                    dismissing.finish();
                }
            }).start();
            return;
        }

        final long at = intent.getLongExtra("at", System.currentTimeMillis());
        // The texts are in the encrypted store, and reading it calls into the
        // Keystore: not something to do on the main thread.
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                if (ReminderNotifier.ACTION_SNOOZE.equals(action)) snooze(app, key);
                else if (ReminderNotifier.ACTION_DONE.equals(action)) done(app, key, intent);
                else if (ReminderNotifier.ACTION_SWIPED.equals(action)) putBack(app, key);
                else fire(app, key, at);
            } catch (RuntimeException e) {
                Log.w(TAG, "Handling a reminder failed: " + e.getClass().getSimpleName());
            } finally {
                pending.finish();
            }
        }).start();
    }

    private static void fire(Context app, String key, long at) {
        ReminderStore store = ReminderStore.get(app);
        if (store.isEnabled() && !store.wasFired(key)) {
            Reminder r = null;
            boolean readable = true;
            try {
                r = store.find(key);
            } catch (VaultException e) {
                readable = false;
            }
            long now = System.currentTimeMillis();
            if (r != null && r.at > now + EARLY_MS) {
                // Moved to a later time; the call below sets its alarm again.
                r = null;
            } else if (r != null && store.wasFired(r, now)) {
                // A late one shown before under the key an earlier version gave it.
                r = null;
            } else if (r == null && !readable) {
                // The store cannot be read, so the text is unknown, but the alarm
                // was set for a real reminder: show it without its text.
                r = new Reminder(key, at, "", "");
            }
            // Otherwise a missing reminder was withdrawn after its alarm was
            // set (event deleted or changed), and there is nothing to show.
            if (r != null) {
                ReminderNotifier.show(app, r, false);
                store.markFired(key);
            }
        }
        // Top up the alarm queue (only the nearest reminders are scheduled).
        ReminderScheduler.rescheduleAll(app);
    }

    /**
     * Daybook: Done on a task's persistent notification. The task is marked
     * done in the background (TaskDoneWorker), and the app does not open. The
     * receiver is not exported, so only our own notification can ask for this.
     *
     * The tap must not be lost: what to mark done comes with the tap itself
     * (DoneRequest), the job is queued first, and only then does the
     * notification go. When nothing says which task it is, or neither the job
     * nor the app's queue takes it, the notification stays for another tap.
     */
    private static void done(Context app, String key, Intent intent) {
        int notice = Reminder.noticeIdFor(key);
        String cal = intent.getStringExtra(DoneRequest.EXTRA_CAL);
        String uid = intent.getStringExtra(DoneRequest.EXTRA_UID);
        StandingStore.Record record = null;
        if (!DoneRequest.named(cal, uid)) {
            // A notification of an earlier version: its record says which task.
            try {
                record = StandingStore.get(app).find(notice);
            } catch (VaultException e) {
                return;
            }
        }
        DoneRequest request = DoneRequest.of(cal, uid, intent.getLongExtra(DoneRequest.EXTRA_DUE, Reminder.NO_START),
            intent.getBooleanExtra(DoneRequest.EXTRA_FLOATING, false), intent.getStringExtra(DoneRequest.EXTRA_ZONE), record);
        if (request == null) return;
        carryOutDone(app, key, request);
    }

    /**
     * Queues the Done (the job, else the app's queue), then takes the task off the screen: its
     * notification, and its row in the agenda widget, before the server has been asked. Shared by
     * the notification's Done and the widget's check (WidgetActionActivity).
     */
    private static void carryOutDone(Context app, String key, DoneRequest request) {
        int notice = Reminder.noticeIdFor(key);
        if (!TaskDoneWorker.enqueue(app, request)) {
            // No background job: the app does it when it next runs.
            if (!PendingDone.add(app, request.calendar, request.uid, request.due, request.floating, request.zone)) return;
            RemindersPlugin.tellApp("pendingDone");
        }
        long currentDue = ReminderStore.inZone(request.due, request.floating, request.zone, java.util.TimeZone.getDefault());
        try {
            StandingStore.get(app).remove(notice);
        } catch (VaultException | RuntimeException ignored) {
            // Put back after a restart at worst, until the refresh finds the task done.
        }
        try {
            // A later reminder of the task does not put it back while the job waits for a network.
            ReminderStore.get(app).markItemFired(key, request.uid, request.calendar, currentDue, System.currentTimeMillis());
        } catch (VaultException | RuntimeException ignored) {
        }
        androidx.core.app.NotificationManagerCompat nm = androidx.core.app.NotificationManagerCompat.from(app);
        nm.cancel(notice);
        // Daybook: the same task can be on screen more than once (its own reminder, the morning
        // summary's notification of it): Done on any of them, or the widget's check, takes all down.
        int summaryNote = Reminder.noticeIdFor(WidgetActions.doneKey(request.calendar, request.uid, currentDue));
        nm.cancel(summaryNote);
        int rawSummaryNote = Reminder.noticeIdFor(WidgetActions.doneKey(request.calendar, request.uid, request.due));
        if (rawSummaryNote != summaryNote) nm.cancel(rawSummaryNote);
        try {
            ReminderNotifier.cancelStanding(app, StandingStore.get(app).removeWhere(r ->
                request.uid.equals(r.reminder.uid) && request.calendar.equals(r.reminder.calendar)
                    && (currentDue == Reminder.NO_START || r.currentStart() == currentDue)));
        } catch (VaultException | RuntimeException ignored) {
        }
        ReminderNotifier.cancelTaskNotice(app, request.calendar, request.uid, currentDue);
        MorningSummary.tidy(app, summaryNote);
        if (rawSummaryNote != summaryNote) MorningSummary.tidy(app, rawSummaryNote);
        try {
            AgendaStore.removeTask(app, request.calendar, request.uid, currentDue);
        } catch (RuntimeException ignored) {
            // The widget catches up with the next refresh.
        }
    }

    /** Daybook: a persistent notification swiped away comes back, quietly, while its item is not dealt with. */
    private static void putBack(Context app, String key) {
        StandingStore.Record record;
        try {
            record = StandingStore.get(app).find(Reminder.noticeIdFor(key));
        } catch (VaultException e) {
            return;
        }
        if (record != null && ReminderStore.get(app).isEnabled()) ReminderNotifier.show(app, record.reminderNow(), false, true);
    }

    private static void snooze(Context app, String key) {
        Reminder r = null;
        StandingStore.Record standing = null;
        try {
            // Daybook: a snoozed persistent notification is no longer on screen; its copy keeps it when shown.
            standing = StandingStore.get(app).find(Reminder.noticeIdFor(key));
            if (standing != null) StandingStore.get(app).remove(Reminder.noticeIdFor(key));
        } catch (VaultException ignored) {
        }
        try {
            r = ReminderStore.get(app).find(key);
        } catch (VaultException ignored) {
        }
        if (r == null && standing != null) r = standing.reminder;
        if (r == null) r = ReminderNotifier.shown(app, key);
        ReminderNotifier.cancel(app, key);
        long at = System.currentTimeMillis() + ReminderNotifier.SNOOZE_MS;
        // A new key so the snoozed copy is not treated as already fired. An
        // earlier snooze suffix is replaced, or the key would grow with every snooze.
        String snoozedKey = key.replaceFirst("\\|snooze\\d+$", "") + "|snooze" + at;
        // The copy keeps the item's time, which it words again when it is shown.
        ReminderScheduler.scheduleOne(app, r == null ? new Reminder(snoozedKey, at, "", "") : r.snoozed(snoozedKey, at));
    }
}
