package pl.patrykpro.calendar.reminders;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Daybook: redraws the agenda widgets just after midnight, so the heading
 * and the "Today" and "Tomorrow" sections move on with the day even when no
 * refresh runs (Doze, no network). An inexact alarm that may fire while the
 * device idles: a few minutes late is fine for a widget, and it needs no
 * exact-alarm allowance. Armed again by every redraw it causes, by a restart
 * and by a change of the clock or the zone (BootReceiver).
 */
final class WidgetTicker {
    static final String ACTION_TICK = "pl.patrykpro.calendar.WIDGET_TICK";
    private static final int REQUEST_CODE = 0x77;
    /** A little past midnight, so that the day has surely changed when the widget is drawn. */
    private static final long AFTER_MIDNIGHT_MS = 2000;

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

    private static PendingIntent intent(Context context) {
        Intent tick = new Intent(context, AgendaWidgetProvider.class).setAction(ACTION_TICK);
        return PendingIntent.getBroadcast(context, REQUEST_CODE, tick, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Sets the alarm for the coming midnight (replacing one set before), while there is a widget. */
    static void arm(Context context) {
        try {
            AlarmManager am = context.getSystemService(AlarmManager.class);
            if (am == null) return;
            if (!AgendaWidgetProvider.hasWidgets(context)) {
                am.cancel(intent(context));
                return;
            }
            long at = nextLocalMidnight(System.currentTimeMillis(), TimeZone.getDefault()) + AFTER_MIDNIGHT_MS;
            am.setAndAllowWhileIdle(AlarmManager.RTC, at, intent(context));
        } catch (RuntimeException e) {
            // The half-hourly update and the next refresh still redraw it.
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
