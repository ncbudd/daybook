package org.ncbudd.daybook.reminders;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Daybook: redraws the agenda widgets just after timed events end today (so
 * finished events drop off the list) and just after midnight (so the heading
 * and the "Today" and "Tomorrow" sections move on with the day even when no
 * refresh runs in Doze or without network). Midnight uses an inexact idle-safe
 * alarm; an event's end uses a plain inexact alarm that never wakes a sleeping
 * phone. Armed again by every redraw, every agenda change, a restart and a
 * change of the clock or the zone (BootReceiver).
 */
final class WidgetTicker {
    static final String ACTION_TICK = "org.ncbudd.daybook.WIDGET_TICK";
    private static final int REQUEST_CODE = 0x77;
    /** A little past the target instant, so the event has surely ended or the day has changed when the widget is drawn. */
    private static final long AFTER_TICK_MS = 2000;

    private WidgetTicker() {}

    /** The next local midnight after {@code now} in {@code zone} (DST days included). */
    static long nextLocalMidnight(long now, TimeZone zone) {
        Calendar c = new GregorianCalendar(zone, Locale.ROOT);
        c.setTimeInMillis(now);
        c.set(Calendar.HOUR_OF_DAY, 0);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        c.add(Calendar.DAY_OF_MONTH, 1);
        return c.getTimeInMillis();
    }

    /**
     * When the widget next needs a redraw: the earlier of the next local
     * midnight and the end of the next timed event that ends later today.
     * Tasks and all-day items are skipped; a null or empty list yields midnight.
     */
    static long nextRedraw(long now, TimeZone zone, List<AgendaStore.Item> items) {
        long best = nextLocalMidnight(now, zone);
        if (items == null) return best;
        for (AgendaStore.Item item : items) {
            if (item == null || item.task || item.allDay) continue;
            long end = item.endNow();
            if (end > now && end < best) best = end;
        }
        return best;
    }

    private static PendingIntent intent(Context context) {
        Intent tick = new Intent(context, AgendaWidgetProvider.class).setAction(ACTION_TICK);
        return PendingIntent.getBroadcast(context, REQUEST_CODE, tick, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Sets the alarm for the next redraw (replacing one set before), while there is a widget. */
    static void arm(Context context) {
        try {
            AlarmManager am = context.getSystemService(AlarmManager.class);
            if (am == null) return;
            if (!AgendaWidgetProvider.hasWidgets(context)) {
                am.cancel(intent(context));
                return;
            }
            long now = System.currentTimeMillis();
            TimeZone zone = TimeZone.getDefault();
            long midnight = nextLocalMidnight(now, zone);
            List<AgendaStore.Item> items = null;
            try {
                items = AgendaStore.read(context);
            } catch (RuntimeException e) {
                // If reading the agenda fails, fall back to midnight.
            }
            long target = nextRedraw(now, zone, items);
            long at = target + AFTER_TICK_MS;
            if (target < midnight) am.set(AlarmManager.RTC, at, intent(context));
            else am.setAndAllowWhileIdle(AlarmManager.RTC, at, intent(context));
        } catch (RuntimeException e) {
            // The next refresh or change of the agenda still redraws it.
        }
    }

    static void cancel(Context context) {
        try {
            AlarmManager am = context.getSystemService(AlarmManager.class);
            if (am != null) am.cancel(intent(context));
        } catch (RuntimeException ignored) {
        }
    }
}
