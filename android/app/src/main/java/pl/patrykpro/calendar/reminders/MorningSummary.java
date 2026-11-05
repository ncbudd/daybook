package pl.patrykpro.calendar.reminders;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;

import pl.patrykpro.calendar.MainActivity;
import pl.patrykpro.calendar.R;

/**
 * Daybook: the morning summary. One notification a day, at the time set in the
 * app (7:00 unless changed): today's events and the tasks due today or
 * overdue, from the agenda (AgendaStore).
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

    /** What the notification says. */
    static final class Content {
        final String title;
        final List<String> lines;

        Content(String title, List<String> lines) {
            this.title = title;
            this.lines = lines;
        }
    }

    interface TimeText {
        String time(long millis);
    }

    /**
     * The summary of the day from {@code dayStart} to {@code dayEnd}: its
     * events (all-day first) and its open tasks, overdue ones too.
     */
    static Content build(List<AgendaStore.Item> items, long dayStart, long dayEnd, TimeText fmt) {
        List<String> allDay = new ArrayList<>();
        List<String> timed = new ArrayList<>();
        List<String> tasks = new ArrayList<>();
        int events = 0;
        int taskCount = 0;
        for (AgendaStore.Item item : items) {
            String title = item.title.isEmpty() ? "(No title)" : item.title;
            if (item.task) {
                if (item.start >= dayEnd) continue;
                taskCount++;
                if (item.start < dayStart) tasks.add("Overdue · " + title);
                else tasks.add((item.allDay ? "Task · " : fmt.time(item.start) + " · ") + title);
                continue;
            }
            boolean overlaps = item.start < dayEnd && (item.end > dayStart || item.start >= dayStart);
            if (!overlaps) continue;
            events++;
            if (item.allDay || (item.start < dayStart && item.end >= dayEnd)) allDay.add("All day · " + title);
            else timed.add((item.start < dayStart ? "Until " + fmt.time(item.end) : fmt.time(item.start)) + " · " + title + (item.place.isEmpty() ? "" : " — " + shortPlace(item.place)));
        }
        List<String> lines = new ArrayList<>(allDay);
        lines.addAll(timed);
        lines.addAll(tasks);
        List<String> counts = new ArrayList<>();
        if (events > 0) counts.add(count(events, "event"));
        if (taskCount > 0) counts.add(count(taskCount, "task"));
        String title = counts.isEmpty() ? "Nothing on the calendar today" : "Today: " + String.join(", ", counts);
        return new Content(title, lines);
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
        DateFormat timeFormat = android.text.format.DateFormat.getTimeFormat(context);
        Content content = build(AgendaStore.read(context), dayStart, dayEnd, millis -> timeFormat.format(new Date(millis)));

        Intent open = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(context, CHANNEL_ID.hashCode(), open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String day = new SimpleDateFormat("EEEE, MMMM d", Locale.getDefault()).format(new Date(dayStart));

        NotificationCompat.InboxStyle style = new NotificationCompat.InboxStyle().setBigContentTitle(content.title);
        for (int i = 0; i < content.lines.size() && i < MAX_LINES; i++) style.addLine(content.lines.get(i));
        if (content.lines.size() > MAX_LINES) style.setSummaryText("+" + (content.lines.size() - MAX_LINES) + " more");
        else style.setSummaryText(day);

        Notification redacted = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_calendar)
            .setColor(ACCENT)
            .setContentTitle("Your day")
            .setContentText(day)
            .build();
        String first = content.lines.isEmpty() ? "Enjoy the open day." : String.join(" · ", content.lines.subList(0, Math.min(2, content.lines.size())));
        NotificationCompat.Builder b = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_calendar)
            .setColor(ACCENT)
            .setContentTitle(content.title)
            .setContentText(first)
            .setStyle(content.lines.isEmpty() ? new NotificationCompat.BigTextStyle().bigText(first) : style)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(redacted)
            .setWhen(r.at)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setContentIntent(contentIntent);
        try {
            // One summary at a time: today's replaces yesterday's if it is still there.
            nm.notify(CHANNEL_ID.hashCode(), b.build());
            return true;
        } catch (SecurityException e) {
            return false;
        }
    }
}
