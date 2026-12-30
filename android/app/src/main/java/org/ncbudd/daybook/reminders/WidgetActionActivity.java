package org.ncbudd.daybook.reminders;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;

/**
 * Daybook: the one target of the widget list's taps (AgendaWidgetProvider) and of the launcher
 * icon's shortcuts (res/xml/shortcuts.xml). It shows nothing and
 * finishes at once. An event or task row opens that item in the app (OpenItem), a day heading
 * or an unnamed row opens its day, and a task's check hands the task to the same code as Done
 * on a notification (ReminderReceiver), without bringing the app forward. Not exported: only
 * our own widget's PendingIntent and our own shortcuts name it.
 */
public class WidgetActionActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent in = getIntent();
        String action = in == null ? null : in.getStringExtra(AgendaWidgetProvider.EXTRA_ACTION);
        if (WidgetActions.ACTION_COMPLETE_TASK.equals(action)) {
            complete(in);
        } else {
            open(in, action);
        }
        if (Build.VERSION.SDK_INT >= 34) {
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0);
            finish();
        } else {
            finish();
            suppressLegacyCloseTransition();
        }
    }

    @SuppressWarnings("deprecation")
    private void suppressLegacyCloseTransition() {
        overridePendingTransition(0, 0);
    }

    private void complete(Intent in) {
        String cal = in.getStringExtra(DoneRequest.EXTRA_CAL);
        String uid = in.getStringExtra(DoneRequest.EXTRA_UID);
        if (!DoneRequest.named(cal, uid)) return;
        long due = in.getLongExtra(DoneRequest.EXTRA_DUE, Reminder.NO_START);
        Intent done = new Intent(this, ReminderReceiver.class)
            .setAction(ReminderNotifier.ACTION_DONE)
            .putExtra("key", WidgetActions.doneKey(cal, uid, due))
            .putExtra(DoneRequest.EXTRA_CAL, cal)
            .putExtra(DoneRequest.EXTRA_UID, uid)
            .putExtra(DoneRequest.EXTRA_DUE, due)
            .putExtra(DoneRequest.EXTRA_FLOATING, in.getBooleanExtra(DoneRequest.EXTRA_FLOATING, false))
            .putExtra(DoneRequest.EXTRA_ZONE, in.getStringExtra(DoneRequest.EXTRA_ZONE));
        sendBroadcast(done);
    }

    private void open(Intent in, String action) {
        Intent open = AgendaWidgetProvider.openApp(this);
        // An item that is not named properly: its day.
        if (OpenItem.ACTION.equals(action) && !OpenItem.copy(in, open)) action = AgendaWidgetProvider.ACTION_OPEN_DAY;
        if (action != null) open.putExtra(AgendaWidgetProvider.EXTRA_ACTION, action);
        if (in != null && in.hasExtra(AgendaWidgetProvider.EXTRA_DAY)) open.putExtra(AgendaWidgetProvider.EXTRA_DAY, in.getLongExtra(AgendaWidgetProvider.EXTRA_DAY, 0));
        startActivity(open);
    }
}
