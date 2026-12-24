package org.ncbudd.daybook.reminders;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.service.notification.StatusBarNotification;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;

import org.ncbudd.daybook.MainActivity;
import org.ncbudd.daybook.R;

/**
 * Daybook: the morning summary. One notification a day, at the time set in the
 * app (7:00 unless changed): today's events and the tasks due today or
 * overdue, from the agenda (AgendaStore). Each task that can be marked done
 * gets a notification of its own with Done, grouped under the summary; the
 * events share one.
 *
 * It rides on the reminder engine: each day's summary is a reminder in the set
 * {@link #SET}, keyed by its date and tied to the wall clock, which the app
 * and the background refresh both keep for the coming days. So it gets the
 * exact alarm, the restore after a reboot and the move with the time zone
 * that reminders have. The text is made when it fires, from the agenda as it
 * is then, not when it was scheduled.
 */
public final class MorningSummary {
    public static final String SET = "daybook-summary";
    static final String PREFIX = SET + "|";
    public static final String CHANNEL_ID = "daybook_summary";
    /** Days ahead that summaries are scheduled for; the refresh tops them up every half hour. */
    static final int DAYS_AHEAD = 7;
    /** Lines in the expanded notification; the rest is counted. */
    static final int MAX_LINES = 7;
    private static final int ACCENT = 0xFF2A231E;

    private MorningSummary() {}

    public static boolean isSummary(String key) {
        return key != null && key.startsWith(PREFIX);
    }

    /**
     * The summaries from {@code now} on for {@link #DAYS_AHEAD} days, at
     * {@code minutes} past midnight, local time. Keys and texts are the app's
     * (src/daybook/agenda.ts summaryReminders), so that the same set from
     * either is the same.
     */
    static List<Reminder> reminders(boolean enabled, int minutes, long now) {
        List<Reminder> out = new ArrayList<>();
        if (!enabled) return out;
        SimpleDateFormat day = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT);
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(now);
        c.set(Calendar.HOUR_OF_DAY, 0);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        for (int i = 0; i <= DAYS_AHEAD; i++) {
            Calendar at = (Calendar) c.clone();
            at.add(Calendar.DAY_OF_MONTH, i);
            String key = PREFIX + day.format(at.getTime());
            at.set(Calendar.HOUR_OF_DAY, minutes / 60);
            at.set(Calendar.MINUTE, minutes % 60);
            if (at.getTimeInMillis() <= now) continue;
            out.add(new Reminder(key, at.getTimeInMillis(), "Morning summary", "", true));
        }
        return out;
    }

    /**
     * What the notification says. {@code lines} is the whole day; {@code tasks} are the tasks that
     * get a notification of their own, with Done, and {@code rest} the lines left for the grouped
     * one (the events, and any task that cannot be marked done from a notification).
     */
    static final class Content {
        final String title;
        final List<String> lines;
        final List<String> rest;
        final List<TaskNote> tasks;

        Content(String title, List<String> lines, List<String> rest, List<TaskNote> tasks) {
            this.title = title;
            this.lines = lines;
            this.rest = rest;
            this.tasks = tasks;
        }
    }

    /** A task of the day shown on its own: the task, and when it was due ("Overdue", "Due today", "Due 15:00"). */
    static final class TaskNote {
        final AgendaStore.Item item;
        final String when;

        TaskNote(AgendaStore.Item item, String when) {
            this.item = item;
            this.when = when;
        }
    }

    /** The notifications of one morning share this group: the summary heads it. */
    static final String GROUP = "org.ncbudd.daybook.SUMMARY";

    interface TimeText {
        String time(long millis);
    }

    /**
     * The summary of the day from {@code dayStart} to {@code dayEnd}: its
     * events (all-day first) and its open tasks, overdue ones too. Without
     * {@code items} (they cannot be read now) it does not call the day empty.
     */
    static Content build(List<AgendaStore.Item> items, long dayStart, long dayEnd, TimeText fmt) {
        if (items == null) {
            List<String> line = Collections.singletonList("Open Daybook to see it.");
            return new Content("Your day", line, line, Collections.emptyList());
        }
        List<String> allDay = new ArrayList<>();
        List<String> timed = new ArrayList<>();
        List<String> tasks = new ArrayList<>();
        List<String> unsplit = new ArrayList<>();
        List<TaskNote> split = new ArrayList<>();
        int events = 0;
        int taskCount = 0;
        for (AgendaStore.Item item : items) {
            String title = item.title.isEmpty() ? "(No title)" : item.title;
            if (item.task) {
                long due = ReminderStore.inZone(item.start, item.floating, item.zone, java.util.TimeZone.getDefault());
                if (due >= dayEnd) continue;
                taskCount++;
                String line = due < dayStart ? "Overdue · " + title : (item.allDay ? "Task · " : fmt.time(due) + " · ") + title;
                tasks.add(line);
                if (item.completable() && split.size() < MAX_TASK_NOTES) split.add(new TaskNote(item, due < dayStart ? "Overdue" : item.allDay ? "Due today" : "Due " + fmt.time(due)));
                else unsplit.add(line);
                continue;
            }
            long start = item.startNow();
            long end = item.endNow();
            boolean overlaps = start < dayEnd && (end > dayStart || start >= dayStart);
            if (!overlaps) continue;
            events++;
            if (item.allDay || (start < dayStart && end >= dayEnd)) allDay.add("All day · " + title);
            else timed.add((start < dayStart ? "Until " + fmt.time(end) : fmt.time(start)) + " · " + title + (item.place.isEmpty() ? "" : " — " + shortPlace(item.place)));
        }
        List<String> lines = new ArrayList<>(allDay);
        lines.addAll(timed);
        List<String> rest = new ArrayList<>(lines);
        rest.addAll(unsplit);
        lines.addAll(tasks);
        List<String> counts = new ArrayList<>();
        if (events > 0) counts.add(count(events, "event"));
        if (taskCount > 0) counts.add(count(taskCount, "task"));
        String title = counts.isEmpty() ? "Nothing on the calendar today" : "Today: " + String.join(", ", counts);
        return new Content(title, lines, rest, split);
    }

    private static String count(int n, String noun) {
        return n + " " + noun + (n == 1 ? "" : "s");
    }

    /** The first part of an address: "Pinewood Dentistry, 775 Johnson Ferry Rd…" → "Pinewood Dentistry". */
    static String shortPlace(String place) {
        int comma = place.indexOf(',');
        String head = comma > 0 ? place.substring(0, comma) : place;
        return head.length() > 40 ? head.substring(0, 39) + "…" : head;
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Morning summary", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("Your day at a glance, once each morning");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        nm.createNotificationChannel(channel);
    }

    /**
     * Shows the summary of the day {@code r} is for. One that comes late (the
     * phone was off in the morning) is still shown on its own day, and not
     * after: yesterday's summary is of no use.
     */
    static boolean show(Context context, Reminder r) {
        long now = System.currentTimeMillis();
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(r.at);
        c.set(Calendar.HOUR_OF_DAY, 0);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        long dayStart = c.getTimeInMillis();
        c.add(Calendar.DAY_OF_MONTH, 1);
        long dayEnd = c.getTimeInMillis();
        if (now >= dayEnd) return false;

        ensureChannel(context);
        NotificationManagerCompat nm = NotificationManagerCompat.from(context);
        if (!nm.areNotificationsEnabled()) return false;
        DateFormat timeFormat = Clock.times(context);
        Content content = build(AgendaStore.read(context), dayStart, dayEnd, millis -> timeFormat.format(new Date(millis)));

        Intent open = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(context, SUMMARY_ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String day = new SimpleDateFormat("EEEE, MMMM d", Locale.getDefault()).format(new Date(dayStart));
        // Daybook: each task the notification can mark done gets one of its own, with Done; the
        // events stay together in one. The summary heads the group, and only it makes a sound.
        boolean grouped = !content.tasks.isEmpty();

        String first = content.lines.isEmpty() ? "Enjoy the open day." : String.join(" · ", content.lines.subList(0, Math.min(2, content.lines.size())));
        NotificationCompat.Builder b = base(context, r.at, contentIntent, "Your day", day)
            .setContentTitle(content.title)
            .setContentText(first)
            .setStyle(content.lines.isEmpty() ? new NotificationCompat.BigTextStyle().bigText(first) : inbox(content.title, content.lines, day))
            .setAutoCancel(true);
        if (grouped) b.setGroup(GROUP).setGroupSummary(true).setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY);
        try {
            // One morning at a time: today's replaces yesterday's, tasks and all, if they are still there.
            clearGroup(context, -1);
            if (grouped) {
                int order = 0;
                if (!content.rest.isEmpty()) {
                    String restFirst = String.join(" · ", content.rest.subList(0, Math.min(2, content.rest.size())));
                    nm.notify(EVENTS_ID, child(context, r.at, contentIntent, order++)
                        .setContentTitle("On the calendar today")
                        .setContentText(restFirst)
                        .setStyle(inbox("On the calendar today", content.rest, day))
                        .setAutoCancel(true)
                        .build());
                }
                for (TaskNote t : content.tasks) {
                    AgendaStore.Item item = t.item;
                    java.util.TimeZone tz = java.util.TimeZone.getDefault();
                    long due = ReminderStore.inZone(item.start, item.floating, item.zone, tz);
                    String zone = item.floating ? tz.getID() : "";
                    String key = WidgetActions.doneKey(item.calendar, item.uid, due);
                    int id = Reminder.noticeIdFor(key);
                    Intent done = new Intent(context, ReminderReceiver.class)
                        .setAction(ReminderNotifier.ACTION_DONE)
                        .setData(android.net.Uri.parse("calendar://summary-done/" + id))
                        .putExtra("key", key)
                        .putExtra(DoneRequest.EXTRA_CAL, item.calendar)
                        .putExtra(DoneRequest.EXTRA_UID, item.uid)
                        .putExtra(DoneRequest.EXTRA_DUE, due)
                        .putExtra(DoneRequest.EXTRA_FLOATING, item.floating)
                        .putExtra(DoneRequest.EXTRA_ZONE, zone);
                    PendingIntent donePi = PendingIntent.getBroadcast(context, id, done, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
                    android.os.Bundle extras = new android.os.Bundle();
                    extras.putBoolean(ReminderNotifier.EXTRA_TASK, true);
                    extras.putString(ReminderNotifier.EXTRA_UID, item.uid);
                    extras.putString(ReminderNotifier.EXTRA_CAL, item.calendar);
                    extras.putBoolean(ReminderNotifier.EXTRA_FLOATING, item.floating);
                    extras.putString(ReminderNotifier.EXTRA_ZONE, zone);
                    extras.putLong(ReminderNotifier.EXTRA_START, due);
                    nm.notify(id, child(context, r.at, contentIntent, order++)
                        .setContentTitle(item.title.isEmpty() ? "(No title)" : item.title)
                        .setContentText(t.when)
                        // Stays until Done or a swipe: opening the app does not do the task.
                        .setAutoCancel(false)
                        .addExtras(extras)
                        .addAction(0, context.getString(R.string.reminder_done), donePi)
                        .build());
                }
            }
            nm.notify(SUMMARY_ID, b.build());
            return true;
        } catch (SecurityException e) {
            return false;
        }
    }

    /**
     * Tasks with a notification of their own; the rest are lines in the list. Android shows an
     * app at most 50 at a time and drops the others silently, later reminders among them.
     */
    static final int MAX_TASK_NOTES = 20;
    static final int SUMMARY_ID = CHANNEL_ID.hashCode();
    static final int EVENTS_ID = (CHANNEL_ID + "|events").hashCode();

    private static NotificationCompat.Builder base(Context context, long at, PendingIntent contentIntent, String publicTitle, String publicText) {
        Notification redacted = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_calendar)
            .setColor(ACCENT)
            .setContentTitle(publicTitle)
            .setContentText(publicText)
            .build();
        return new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_calendar)
            .setColor(ACCENT)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(redacted)
            .setWhen(at)
            .setShowWhen(true)
            .setContentIntent(contentIntent);
    }

    /** A notification under the summary: silent (the summary has sounded), kept in the order of the day. */
    private static NotificationCompat.Builder child(Context context, long at, PendingIntent contentIntent, int order) {
        return base(context, at, contentIntent, "Your day", "Daybook")
            .setGroup(GROUP)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
            .setSortKey(String.format(Locale.ROOT, "%04d", order));
    }

    private static NotificationCompat.InboxStyle inbox(String title, List<String> lines, String day) {
        NotificationCompat.InboxStyle style = new NotificationCompat.InboxStyle().setBigContentTitle(title);
        for (int i = 0; i < lines.size() && i < MAX_LINES; i++) style.addLine(lines.get(i));
        if (lines.size() > MAX_LINES) style.setSummaryText("+" + (lines.size() - MAX_LINES) + " more");
        else style.setSummaryText(day);
        return style;
    }

    /** Takes down the notifications of the morning's group, all but {@code keep}. */
    private static void clearGroup(Context context, int keep) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        try {
            for (StatusBarNotification s : nm.getActiveNotifications()) {
                if (s.getId() != keep && GROUP.equals(s.getNotification().getGroup())) nm.cancel(s.getTag(), s.getId());
            }
        } catch (RuntimeException ignored) {
            // Some devices fail this call; today's notifications replace what they can.
        }
    }

    /**
     * Daybook: after a task of the morning was marked done ({@code gone}, already cancelled): when
     * nothing is left under the summary, the summary goes too, rather than heading an empty group.
     */
    static void tidy(Context context, int gone) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        try {
            boolean summary = false;
            for (StatusBarNotification s : nm.getActiveNotifications()) {
                if (!GROUP.equals(s.getNotification().getGroup()) || s.getId() == gone) continue;
                if (s.getId() == SUMMARY_ID && s.getTag() == null) summary = true;
                else return;
            }
            if (summary) nm.cancel(SUMMARY_ID);
        } catch (RuntimeException ignored) {
        }
    }
}
