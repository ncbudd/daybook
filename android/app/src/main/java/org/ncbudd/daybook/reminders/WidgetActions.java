package org.ncbudd.daybook.reminders;

import android.content.Intent;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Daybook: what a tap in the widget's list asks for. A list gets one
 * PendingIntent template, so every row's tap goes to the same no-screen
 * activity (WidgetActionActivity), and the row's own fill-in extras say what to
 * do: open an event or task, open a day, or mark a task done without opening
 * the app.
 */
final class WidgetActions {
    /** With AgendaWidgetProvider.EXTRA_ACTION: mark the task done, as Done on its notification does. */
    static final String ACTION_COMPLETE_TASK = "complete-task";

    private WidgetActions() {}

    /** The extras of a tap on a heading or an unnamed row: open the app on {@code day} (none for a row without a day: the app opens as it is). */
    static Map<String, Object> openDayExtras(long day) {
        Map<String, Object> extras = new LinkedHashMap<>();
        if (day > 0) {
            extras.put(AgendaWidgetProvider.EXTRA_ACTION, AgendaWidgetProvider.ACTION_OPEN_DAY);
            extras.put(AgendaWidgetProvider.EXTRA_DAY, day);
        }
        return extras;
    }

    /** The extras of a tap on an item row: open that event or task (OpenItem) on {@code day}, the day it was tapped under; when it is not named, that day alone. */
    static Map<String, Object> openItemExtras(String calendar, String uid, long start, long day) {
        if (!OpenItem.named(calendar, uid, start)) return openDayExtras(day);
        Map<String, Object> extras = new LinkedHashMap<>();
        extras.put(AgendaWidgetProvider.EXTRA_ACTION, OpenItem.ACTION);
        extras.put(OpenItem.EXTRA_CAL, calendar);
        extras.put(OpenItem.EXTRA_UID, uid);
        extras.put(OpenItem.EXTRA_START, start);
        if (day > 0) extras.put(AgendaWidgetProvider.EXTRA_DAY, day);
        return extras;
    }

    /** The extras of a tap on {@code row}: its item when it names one, else its day. */
    static Map<String, Object> tapExtras(AgendaWidgetService.Row row) {
        if (row.isHeading()) return openDayExtras(row.day);
        return openItemExtras(row.calendar, row.uid, row.start, row.day);
    }

    /** The extras of a tap on a task's check: what Done on its notification carries (DoneRequest). */
    static Map<String, Object> completeExtras(String calendar, String uid, long due, boolean floating, String zone) {
        Map<String, Object> extras = new LinkedHashMap<>();
        extras.put(AgendaWidgetProvider.EXTRA_ACTION, ACTION_COMPLETE_TASK);
        extras.put(DoneRequest.EXTRA_CAL, calendar);
        extras.put(DoneRequest.EXTRA_UID, uid);
        extras.put(DoneRequest.EXTRA_DUE, due);
        extras.put(DoneRequest.EXTRA_FLOATING, floating);
        extras.put(DoneRequest.EXTRA_ZONE, zone == null ? "" : zone);
        return extras;
    }

    /**
     * The key Done is sent under: the notification id comes from it, and the item part of a
     * reminder's key is "calendar|uid|due" (a reminder's own ends with its lead time).
     */
    static String doneKey(String calendar, String uid, long due) {
        return calendar + "|" + uid + "|" + due + "|widget";
    }

    /** Puts {@code extras} (string, long, boolean) on {@code intent}. */
    static Intent fill(Intent intent, Map<String, Object> extras) {
        for (Map.Entry<String, Object> e : extras.entrySet()) {
            Object v = e.getValue();
            if (v instanceof Long) intent.putExtra(e.getKey(), (long) v);
            else if (v instanceof Boolean) intent.putExtra(e.getKey(), (boolean) v);
            else intent.putExtra(e.getKey(), String.valueOf(v));
        }
        return intent;
    }
}
