package org.ncbudd.daybook.reminders;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

import org.ncbudd.daybook.MainActivity;
import org.ncbudd.daybook.R;

/**
 * Daybook: the home-screen widget. Today's date on top, with a + for a new
 * event (or task), and the coming days below it (AgendaWidgetService), from
 * the agenda the app and the background refresh keep (AgendaStore). Each
 * widget is set up on its own (WidgetConfigActivity, WidgetOptions): days,
 * tasks, places, calendars, look, background and the +. A tap on the date
 * opens the app; on an item, that item's day; the check of a task marks it done without opening the app.
 */
public class AgendaWidgetProvider extends AppWidgetProvider {
    /** Daybook: whether any agenda widget is on the home screen (the worker keeps those fresh even with reminders off). */
    public static boolean hasWidgets(Context context) {
        try {
            return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, AgendaWidgetProvider.class)).length > 0;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** The intent extra that asks the app for a new event (IncomingPlugin). */
    public static final String EXTRA_ACTION = "org.ncbudd.daybook.daybookAction";
    public static final String ACTION_NEW_EVENT = "new-event";
    public static final String ACTION_NEW_TASK = "new-task";
    public static final String ACTION_OPEN_DAY = "open-day";
    /** With ACTION_OPEN_DAY: the day (its local midnight, ms). */
    public static final String EXTRA_DAY = "org.ncbudd.daybook.daybookDay";

    @Override
    public void onDeleted(Context context, int[] ids) {
        for (int id : ids) WidgetOptions.remove(context, id);
    }

    @Override
    public void onDisabled(Context context) {
        WidgetTicker.cancel(context);
    }

    /**
     * Daybook: the midnight alarm (WidgetTicker) and a change of the date, the
     * clock or the zone redraw every widget: its heading and its "Today" are
     * only true for the day they were drawn on.
     */
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (WidgetTicker.ACTION_TICK.equals(action) || Intent.ACTION_DATE_CHANGED.equals(action)
            || Intent.ACTION_TIME_CHANGED.equals(action) || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            // The cached zone may still be the old one in this process.
            if (Intent.ACTION_TIMEZONE_CHANGED.equals(action)) TimeZone.setDefault(null);
            refresh(context);
            WidgetTicker.arm(context);
            return;
        }
        super.onReceive(context, intent);
    }

    /** Draws one widget again, after its settings changed. */
    public static void refreshOne(Context context, int id) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return;
        manager.updateAppWidget(id, views(context, id));
        manager.notifyAppWidgetViewDataChanged(new int[] {id}, R.id.widget_list);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(context, id));
        manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list);
        WidgetTicker.arm(context);
    }

    /** Draws every widget again: the agenda changed, or the day did. */
    public static void refresh(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return;
        int[] ids;
        try {
            ids = manager.getAppWidgetIds(new ComponentName(context, AgendaWidgetProvider.class));
        } catch (RuntimeException e) {
            return;
        }
        if (ids == null || ids.length == 0) return;
        for (int id : ids) manager.updateAppWidget(id, views(context, id));
        manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list);
    }

    private static RemoteViews views(Context context, int id) {
        RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.daybook_widget);
        WidgetOptions options = WidgetOptions.load(context, id);
        WidgetLook look = WidgetLook.of(context, options);
        Date now = new Date();
        v.setTextViewText(R.id.widget_weekday, new SimpleDateFormat("EEEE", Locale.getDefault()).format(now));
        v.setTextViewText(R.id.widget_date, new SimpleDateFormat("MMMM d", Locale.getDefault()).format(now));

        Intent list = new Intent(context, AgendaWidgetService.class)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
        // A data URI of its own, or the system would hand every widget the same list.
        list.setData(Uri.parse("daybook-widget://agenda/" + id));
        v.setRemoteAdapter(R.id.widget_list, list);
        v.setEmptyView(R.id.widget_list, R.id.widget_empty);

        PendingIntent open = PendingIntent.getActivity(context, 0, openApp(context),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        v.setOnClickPendingIntent(R.id.widget_header, open);
        v.setOnClickPendingIntent(R.id.widget_empty, open);
        // The template of the items' taps: mutable from Android 12 on, as the list fills it in.
        int templateFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        v.setPendingIntentTemplate(R.id.widget_list, PendingIntent.getActivity(context, 1, actionTarget(context), templateFlags));

        boolean task = WidgetOptions.ADD_TASK.equals(options.add);
        String addAction = task ? ACTION_NEW_TASK : ACTION_NEW_EVENT;
        Intent add = openApp(context).putExtra(EXTRA_ACTION, addAction).setData(Uri.parse("daybook-widget://" + addAction));
        v.setOnClickPendingIntent(R.id.widget_add, PendingIntent.getActivity(context, task ? 3 : 2, add, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        v.setViewVisibility(R.id.widget_add, WidgetOptions.ADD_NONE.equals(options.add) ? View.GONE : View.VISIBLE);
        v.setContentDescription(R.id.widget_add, context.getString(task ? R.string.widget_add_task : R.string.widget_add));
        style(v, options, look);
        return v;
    }

    /** The look and background a widget is set to (WidgetOptions). */
    private static void style(RemoteViews v, WidgetOptions options, WidgetLook look) {
        if (look != null) {
            v.setImageViewResource(R.id.widget_bg, look.background);
            v.setTextColor(R.id.widget_weekday, look.accent);
            v.setTextColor(R.id.widget_date, look.text);
            v.setTextColor(R.id.widget_empty, look.textWeak);
            v.setInt(R.id.widget_add, "setBackgroundResource", look.addBackground);
            v.setImageViewResource(R.id.widget_add, R.drawable.widget_add_icon_plain);
            v.setInt(R.id.widget_add, "setColorFilter", look.accentContrast);
        }
        v.setInt(R.id.widget_bg, "setImageAlpha", Math.round(options.opacity * 255 / 100f));
        // A see-through widget has no header band: it would sit on the wallpaper alone.
        if (options.opacity < 100) v.setInt(R.id.widget_header, "setBackgroundColor", 0);
        else if (look != null) v.setInt(R.id.widget_header, "setBackgroundResource", look.header);
    }

    /** The template of the list's taps (WidgetActionActivity): the row's fill-in says open a day or mark a task done. */
    static Intent actionTarget(Context context) {
        return new Intent(context, WidgetActionActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
    }

    static Intent openApp(Context context) {
        return new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }
}
