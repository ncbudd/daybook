package org.ncbudd.daybook.reminders;

import android.content.Intent;

import com.getcapacitor.JSObject;

/**
 * Daybook: which event or task a tapped reminder opens, on its way from the
 * notification (ReminderNotifier) through the app's intent (IncomingPlugin)
 * to the page (src/daybook/openItem.ts).
 */
public final class OpenItem {
    private OpenItem() {}

    /** The value of {@link AgendaWidgetProvider#EXTRA_ACTION}, and the page's name for it. */
    public static final String ACTION = "open-item";
    private static final String EXTRA_CAL = "org.ncbudd.daybook.open.cal";
    private static final String EXTRA_UID = "org.ncbudd.daybook.open.uid";
    private static final String EXTRA_START = "org.ncbudd.daybook.open.start";

    /** Whether the reminder names its item: not a test notification, nor one whose text could not be read. */
    static boolean named(Reminder r) {
        return r.hasStart() && !r.calendar.isEmpty() && !r.uid.isEmpty();
    }

    /** Has {@code open}, which starts the app, open the item of {@code r}; without one it only opens the app. */
    static void put(Intent open, Reminder r) {
        if (!named(r)) return;
        open.putExtra(AgendaWidgetProvider.EXTRA_ACTION, ACTION)
            .putExtra(EXTRA_CAL, r.calendar)
            .putExtra(EXTRA_UID, r.uid)
            .putExtra(EXTRA_START, r.start);
    }

    /** What the page is told, once: the extras are taken off. Null when they name no item. */
    public static JSObject take(Intent intent) {
        String cal = intent.getStringExtra(EXTRA_CAL);
        String uid = intent.getStringExtra(EXTRA_UID);
        long start = intent.getLongExtra(EXTRA_START, Reminder.NO_START);
        for (String extra : new String[] {AgendaWidgetProvider.EXTRA_ACTION, EXTRA_CAL, EXTRA_UID, EXTRA_START}) intent.removeExtra(extra);
        if (cal == null || uid == null || start == Reminder.NO_START) return null;
        JSObject item = new JSObject();
        item.put("kind", "action");
        item.put("action", ACTION);
        item.put("cal", cal);
        item.put("uid", uid);
        item.put("start", start);
        return item;
    }
}
