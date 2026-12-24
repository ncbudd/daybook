package org.ncbudd.daybook.reminders;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.util.List;
import java.util.TimeZone;

import org.ncbudd.daybook.MainActivity;
import org.ncbudd.daybook.R;
import org.ncbudd.daybook.vault.VaultException;

/** Builds and posts reminder notifications. */
public final class ReminderNotifier {
    public static final String CHANNEL_ID = "calendar_reminders";
    public static final String ACTION_SNOOZE = "org.ncbudd.daybook.REMINDER_SNOOZE";
    public static final String ACTION_DISMISS = "org.ncbudd.daybook.REMINDER_DISMISS";
    /** Daybook: a persistent notification was swiped away (or cleared): it is put back. */
    public static final String ACTION_SWIPED = "org.ncbudd.daybook.REMINDER_SWIPED";
    /** Daybook: Done on a task's persistent notification: marked done in the background (TaskDoneWorker). */
    public static final String ACTION_DONE = "org.ncbudd.daybook.REMINDER_DONE";
    public static final long SNOOZE_MS = 10 * 60 * 1000L;
    /** The brand ink of the icon: the notification's accent (the system lightens it on a dark shade). */
    private static final int ACCENT = 0xFF2A231E;
    /** The colour of the light: the icon's paper, as an ink light would not show. */
    private static final int LIGHT = 0xFFF5F5F3;
    private static final String EXTRA_TEXT_MISSING = "org.ncbudd.daybook.textMissing";
    /** The item's time and the line below it, so that a snooze can word the time again when it fires. */
    static final String EXTRA_START = "org.ncbudd.daybook.start";
    /** {@link Reminder#itemTag}. */
    private static final String EXTRA_ITEM = "org.ncbudd.daybook.item";
    private static final String EXTRA_ALL_DAY = "org.ncbudd.daybook.allDay";
    private static final String EXTRA_DETAIL = "org.ncbudd.daybook.detail";
    /** Daybook: task identity kept on the notification so a snooze keeps Done even after ReminderStore prunes it. */
    static final String EXTRA_TASK = "org.ncbudd.daybook.task";
    static final String EXTRA_UID = "org.ncbudd.daybook.uid";
    static final String EXTRA_CAL = "org.ncbudd.daybook.cal";
    static final String EXTRA_FLOATING = "org.ncbudd.daybook.floating";
    static final String EXTRA_ZONE = "org.ncbudd.daybook.zone";
    private static final String EXTRA_READ_ONLY = "org.ncbudd.daybook.readOnly";

    private ReminderNotifier() {}

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        // Creating a channel that exists only updates its name and description,
        // which is what keeps them in the device language after it changes.
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, context.getString(R.string.reminder_channel_name), NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(context.getString(R.string.reminder_channel_description));
        channel.enableVibration(true);
        channel.enableLights(true);
        channel.setLightColor(LIGHT);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        channel.setSound(sound, new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build());
        nm.createNotificationChannel(channel);
    }

    /**
     * Removes the notification a reminder is shown in. Also under the
     * reminder's own id, which versions up to 1.1.1 posted it under.
     */
    static void cancel(Context context, String key) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        nm.cancel(Reminder.noticeIdFor(key));
        nm.cancel(Reminder.idFor(key));
    }

    private static PendingIntent action(Context context, String action, String path, Reminder r) {
        // Like the alarms, the actions carry the key only.
        Intent intent = new Intent(context, ReminderReceiver.class)
            .setAction(action)
            .setData(Uri.parse("calendar://" + path + "/" + r.id()))
            .putExtra("key", r.key);
        if (ACTION_DONE.equals(action)) {
            // Daybook: what Done needs travels with it, so a tap never depends on reading the
            // vault (DoneRequest). The receiver is not exported and the intent is immutable.
            intent.putExtra(DoneRequest.EXTRA_CAL, r.calendar)
                .putExtra(DoneRequest.EXTRA_UID, r.uid)
                .putExtra(DoneRequest.EXTRA_DUE, r.start)
                .putExtra(DoneRequest.EXTRA_FLOATING, r.startFloating)
                .putExtra(DoneRequest.EXTRA_ZONE, TimeZone.getDefault().getID());
        }
        return PendingIntent.getBroadcast(context, r.id(), intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /**
     * Posts the notification for a reminder. {@code late} marks one that is
     * shown well after its time (the device was off).
     *
     * A reminder without a title is one whose text could not be read from the
     * encrypted store. It is still shown, in general words, because a silent
     * miss is worse than a vague reminder.
     */
    public static boolean show(Context context, Reminder r, boolean late) {
        return show(context, r, late, false);
    }

    /**
     * As above; {@code quiet} puts a persistent notification back without a
     * sound (after a swipe, a restart or an update).
     */
    public static boolean show(Context context, Reminder r, boolean late, boolean quiet) {
        // Daybook: the morning summary is a notification of its own, written when it is shown.
        if (MorningSummary.isSummary(r.key)) return MorningSummary.show(context, r);
        ensureChannel(context);
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        if (!nm.areNotificationsEnabled()) return false;
        // Daybook: a persistent one is kept, to be put back until its item is dealt with.
        String nonce = null;
        if (r.standing()) {
            try {
                List<StandingStore.Record> replaced = new java.util.ArrayList<>();
                nonce = StandingStore.get(context).put(r, System.currentTimeMillis(), replaced);
                cancelStanding(context, replaced);
            } catch (VaultException e) {
                // Shown all the same, as an ordinary notification.
            }
        }
        boolean standing = nonce != null;

        Intent open = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        // Daybook: a tap opens the event or task itself.
        OpenItem.put(open, r);
        PendingIntent contentIntent = PendingIntent.getActivity(context, r.id(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        boolean textMissing = r.title.isEmpty();
        String title = textMissing ? context.getString(R.string.reminder_generic_title) : r.title;
        // The time is worded now, when it is shown: "Today at 18:00" is only true today.
        String text = r.text(RelativeWhen.forDevice(context), System.currentTimeMillis());
        String body = textMissing && text.isEmpty() ? context.getString(R.string.reminder_generic_text) : text;

        // What a locked screen shows when the user hides sensitive content:
        // that there is a reminder and when, but not what it is about.
        Notification redacted = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_calendar)
            .setColor(ACCENT)
            .setContentTitle(context.getString(R.string.reminder_generic_title))
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setWhen(r.at)
            .setShowWhen(true)
            .build();

        NotificationCompat.Builder b = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_calendar)
            .setColor(ACCENT)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(redacted)
            .setWhen(r.at)
            .setShowWhen(true)
            .setAutoCancel(!standing)
            .setContentIntent(contentIntent);
        boolean canDone = r.canDone();
        if (standing) {
            // Daybook: stays: not cancelled by a tap, put back when swiped away (Android 14 lets
            // the user swipe even an ongoing one), and a task's offers Done.
            b.setOngoing(true).setDeleteIntent(action(context, ACTION_SWIPED, "swiped", r));
            if (canDone) b.addAction(0, context.getString(R.string.reminder_done), action(context, ACTION_DONE, "done", r));
            b.addAction(0, context.getString(R.string.reminder_snooze), action(context, ACTION_SNOOZE, "snooze", r));
            if (!canDone) b.addAction(0, context.getString(R.string.reminder_dismiss), action(context, ACTION_DISMISS, "dismiss", r));
        } else {
            if (canDone) b.addAction(0, context.getString(R.string.reminder_done), action(context, ACTION_DONE, "done", r));
            b.addAction(0, context.getString(R.string.reminder_snooze), action(context, ACTION_SNOOZE, "snooze", r))
                .addAction(0, context.getString(R.string.reminder_dismiss), action(context, ACTION_DISMISS, "dismiss", r));
        }
        if (quiet) {
            // Daybook: put back after a swipe, a restart or an update: no sound, vibration or
            // heads-up. setSilent overrides the channel (from Android 8 on by a silent group
            // alert); only-alert-once also keeps a repost of one still showing quiet.
            b.setSilent(true).setOnlyAlertOnce(true);
        } else {
            b.setDefaults(NotificationCompat.DEFAULT_ALL);
        }
        if (late) b.setSubText(context.getString(R.string.reminder_missed));
        Bundle extras = new Bundle();
        if (textMissing) extras.putBoolean(EXTRA_TEXT_MISSING, true);
        if (r.hasStart()) {
            extras.putLong(EXTRA_START, r.start);
            extras.putBoolean(EXTRA_ALL_DAY, r.allDay);
            extras.putString(EXTRA_DETAIL, r.body);
        }
        if (r.task && DoneRequest.named(r.calendar, r.uid)) {
            extras.putBoolean(EXTRA_TASK, true);
            extras.putString(EXTRA_UID, r.uid);
            extras.putString(EXTRA_CAL, r.calendar);
            extras.putBoolean(EXTRA_FLOATING, r.startFloating);
            extras.putString(EXTRA_ZONE, TimeZone.getDefault().getID());
            if (r.readOnly) extras.putBoolean(EXTRA_READ_ONLY, true);
        }
        if (r.itemTag() != 0) extras.putInt(EXTRA_ITEM, r.itemTag());
        if (!extras.isEmpty()) b.addExtras(extras);
        try {
            // Shared by the item's reminders: this one replaces the one shown before it.
            cancelEarlier(context, r);
            nm.notify(r.noticeId(), b.build());
            return true;
        } catch (SecurityException e) {
            // POST_NOTIFICATIONS revoked.
            return false;
        }
    }

    /** Takes away an earlier reminder of the same item that was keyed otherwise, and so stands under another id. */
    private static void cancelEarlier(Context context, Reminder r) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null || r.itemTag() == 0) return;
        try {
            for (StatusBarNotification active : nm.getActiveNotifications()) {
                Bundle extras = active.getNotification().extras;
                if (extras != null && r.replaces(active.getTag(), active.getId(), extras.getInt(EXTRA_ITEM, 0))) nm.cancel(active.getId());
            }
        } catch (RuntimeException ignored) {
            // Some devices fail getActiveNotifications(); then both stay, as before.
        }
    }

    /** Daybook: puts every persistent notification back, quietly (after a restart or an update). */
    public static void repostStanding(Context context) {
        List<StandingStore.Record> records;
        try {
            if (!ReminderStore.get(context).isEnabled()) {
                StandingStore.get(context).clear();
                return;
            }
            records = StandingStore.get(context).all();
        } catch (VaultException e) {
            return;
        }
        for (StandingStore.Record r : records) show(context, r.reminderNow(), false, true);
    }

    /** Daybook: takes down the notifications of records that were removed. */
    static void cancelStanding(Context context, List<StandingStore.Record> gone) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        for (StandingStore.Record r : gone) nm.cancel(r.reminder.noticeId());
    }

    /** Daybook: takes down active notifications (including non-persistent ones) of a task completed elsewhere. */
    static void cancelTaskNotice(Context context, String calendar, String uid, long currentDue) {
        if (!DoneRequest.named(calendar, uid)) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        TimeZone now = TimeZone.getDefault();
        try {
            for (StatusBarNotification active : nm.getActiveNotifications()) {
                if (active.getTag() != null) continue;
                Bundle extras = active.getNotification().extras;
                if (extras == null || !extras.getBoolean(EXTRA_TASK, false)) continue;
                if (!calendar.equals(extras.getString(EXTRA_CAL)) || !uid.equals(extras.getString(EXTRA_UID))) continue;
                if (currentDue != Reminder.NO_START && extras.containsKey(EXTRA_START)) {
                    long start = extras.getLong(EXTRA_START);
                    boolean floating = extras.getBoolean(EXTRA_FLOATING, false);
                    String zone = extras.getString(EXTRA_ZONE, "");
                    long shownDue = ReminderStore.inZone(start, floating, zone, now);
                    if (shownDue != currentDue && start != currentDue) continue;
                }
                nm.cancel(active.getTag(), active.getId());
                if (MorningSummary.GROUP.equals(active.getNotification().getGroup())) MorningSummary.tidy(context, active.getId());
            }
        } catch (RuntimeException ignored) {
            // Some devices fail getActiveNotifications(); direct ID cancels already ran.
        }
    }

    /** Daybook: takes down active non-persistent task notifications whose tasks the refresh shows no longer open. */
    static void cancelCompletedTasks(Context context, java.util.Map<String, ReminderSyncWorker.StandingFindings> standing) {
        if (standing == null || standing.isEmpty()) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        TimeZone now = TimeZone.getDefault();
        try {
            for (StatusBarNotification active : nm.getActiveNotifications()) {
                if (active.getTag() != null) continue;
                Bundle extras = active.getNotification().extras;
                if (extras == null || !extras.getBoolean(EXTRA_TASK, false)) continue;
                String cal = extras.getString(EXTRA_CAL);
                String uid = extras.getString(EXTRA_UID);
                if (!DoneRequest.named(cal, uid)) continue;
                ReminderSyncWorker.StandingFindings f = standing.get(cal);
                if (f == null || !f.tasksListed || f.waiting.contains(uid) || f.unresolvedOpenTaskUids.contains(uid)) continue;
                long currentDue = extras.containsKey(EXTRA_START)
                    ? ReminderStore.inZone(extras.getLong(EXTRA_START), extras.getBoolean(EXTRA_FLOATING, false), extras.getString(EXTRA_ZONE, ""), now)
                    : Reminder.NO_START;
                if (!f.openTasks.contains(StandingStore.token(uid, true, currentDue))) {
                    nm.cancel(active.getTag(), active.getId());
                    if (MorningSummary.GROUP.equals(active.getNotification().getGroup())) MorningSummary.tidy(context, active.getId());
                }
            }
        } catch (RuntimeException ignored) {
        }
    }

    /** Daybook: takes down standing notifications whose items were dealt with, plus any Morning Summary task children and active task notices. */
    static void cancelDealtWith(Context context, List<StandingStore.Record> gone) {
        if (gone.isEmpty()) return;
        cancelStanding(context, gone);
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        for (StandingStore.Record r : gone) {
            if (!r.reminder.task || r.reminder.calendar.isEmpty() || r.reminder.uid.isEmpty()) continue;
            long currentDue = r.currentStart();
            int summaryNote = Reminder.noticeIdFor(WidgetActions.doneKey(r.reminder.calendar, r.reminder.uid, currentDue));
            nm.cancel(summaryNote);
            MorningSummary.tidy(context, summaryNote);
            if (r.reminder.start != currentDue) {
                int originalNote = Reminder.noticeIdFor(WidgetActions.doneKey(r.reminder.calendar, r.reminder.uid, r.reminder.start));
                nm.cancel(originalNote);
                MorningSummary.tidy(context, originalNote);
            }
            cancelTaskNotice(context, r.reminder.calendar, r.reminder.uid, currentDue);
        }
    }

    /**
     * The reminder as its notification currently shows it, or null when the
     * notification is gone. Lets a snooze keep its text even if the reminder
     * has left the store in the meantime (the app only stores future ones).
     */
    static Reminder shown(Context context, String key) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return null;
        try {
            int id = Reminder.noticeIdFor(key);
            int legacyId = Reminder.idFor(key);
            for (StatusBarNotification active : nm.getActiveNotifications()) {
                if ((active.getId() != id && active.getId() != legacyId) || active.getTag() != null) continue;
                Bundle extras = active.getNotification().extras;
                // The general wording is not the reminder's text and must not be kept as such.
                if (extras.getBoolean(EXTRA_TEXT_MISSING)) return null;
                CharSequence title = extras.getCharSequence(Notification.EXTRA_TITLE);
                String shownTitle = title == null ? "" : title.toString();
                boolean isTask = extras.getBoolean(EXTRA_TASK, false);
                String uid = extras.getString(EXTRA_UID, "");
                String cal = extras.getString(EXTRA_CAL, "");
                boolean startFloating = extras.getBoolean(EXTRA_FLOATING, false);
                boolean readOnly = extras.getBoolean(EXTRA_READ_ONLY, false);
                if (extras.containsKey(EXTRA_START)) {
                    // The time is worded again when the copy is shown, from what it was worded from.
                    String detail = extras.getString(EXTRA_DETAIL, "");
                    return new Reminder(key, active.getNotification().when, shownTitle, detail, startFloating, startFloating,
                        extras.getLong(EXTRA_START), extras.getBoolean(EXTRA_ALL_DAY), false, isTask, uid, cal, readOnly);
                }
                CharSequence text = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
                if (text == null) text = extras.getCharSequence(Notification.EXTRA_TEXT);
                return new Reminder(key, active.getNotification().when, shownTitle, text == null ? "" : text.toString(),
                    startFloating, startFloating, Reminder.NO_START, false, false, isTask, uid, cal, readOnly);
            }
        } catch (RuntimeException e) {
            // Some devices fail this call; the caller falls back to a reminder without text.
        }
        return null;
    }
}
