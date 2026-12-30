package org.ncbudd.daybook.reminders;

import android.content.Intent;

import com.getcapacitor.JSObject;

/**
 * Daybook: which event or task a tapped reminder or widget row opens, on its
 * way from the notification (ReminderNotifier) or widget (WidgetActionActivity)
 * through the app's intent (IncomingPlugin) to the page (src/daybook/openItem.ts).
 */
public final class OpenItem {
    private OpenItem() {}

    /** The value of {@link AgendaWidgetProvider#EXTRA_ACTION}, and the page's name for it. */
    public static final String ACTION = "open-item";
    static final String EXTRA_CAL = "org.ncbudd.daybook.open.cal";
    static final String EXTRA_UID = "org.ncbudd.daybook.open.uid";
    static final String EXTRA_START = "org.ncbudd.daybook.open.start";

    /** Whether the fields name an item to open: non-empty, bounded calendar and UID, and a start time. */
    static boolean named(String calendar, String uid, long start) {
        return start != Reminder.NO_START
            && DoneRequest.named(calendar, uid)
            && calendar.length() <= Reminder.MAX_KEY
            && uid.length() <= Reminder.MAX_KEY;
    }

    /** Whether the reminder names its item: not a test notification, nor one whose text could not be read. */
    static boolean named(Reminder r) {
        return r != null && named(r.calendar, r.uid, r.start);
    }

    /** Has {@code open}, which starts the app, open the named item; without valid fields it does nothing and returns false. */
    static boolean put(Intent open, String calendar, String uid, long start) {
        if (!named(calendar, uid, start)) return false;
        open.putExtra(AgendaWidgetProvider.EXTRA_ACTION, ACTION)
            .putExtra(EXTRA_CAL, calendar)
            .putExtra(EXTRA_UID, uid)
            .putExtra(EXTRA_START, start);
        return true;
    }

    /** Has {@code open}, which starts the app, open the item of {@code r}; without one it only opens the app. */
    static void put(Intent open, Reminder r) {
        if (r != null) put(open, r.calendar, r.uid, r.start);
    }

    /** Hands validated item extras from {@code from} on to {@code to}; returns false when {@code from} names no item. */
    static boolean copy(Intent from, Intent to) {
        if (from == null) return false;
        return put(to, from.getStringExtra(EXTRA_CAL), from.getStringExtra(EXTRA_UID), from.getLongExtra(EXTRA_START, Reminder.NO_START));
    }

    /** What the page is told, once: the extras are taken off. Null when they name no item. */
    public static JSObject take(Intent intent) {
        String cal = intent.getStringExtra(EXTRA_CAL);
        String uid = intent.getStringExtra(EXTRA_UID);
        long start = intent.getLongExtra(EXTRA_START, Reminder.NO_START);
        // From the widget: the day it was tapped under (an overdue task's is today, not the day it was due).
        long day = intent.getLongExtra(AgendaWidgetProvider.EXTRA_DAY, 0);
        for (String extra : new String[] {AgendaWidgetProvider.EXTRA_ACTION, AgendaWidgetProvider.EXTRA_DAY, EXTRA_CAL, EXTRA_UID, EXTRA_START}) intent.removeExtra(extra);
        if (!named(cal, uid, start)) return null;
        JSObject item = new JSObject();
        item.put("kind", "action");
        item.put("action", ACTION);
        item.put("cal", cal);
        item.put("uid", uid);
        item.put("start", start);
        if (day > 0) item.put("day", day);
        return item;
    }
}
