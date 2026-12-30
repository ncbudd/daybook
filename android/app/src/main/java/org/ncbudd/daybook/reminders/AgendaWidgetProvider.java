package org.ncbudd.daybook.reminders;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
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
 * opens the app; on a day heading, that day; on an event or task, that item
 * (or its day for an older row); the check of a task marks it done without opening the app.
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
    /** The launcher icon's shortcuts (res/xml/shortcuts.xml). */
    public static final String ACTION_OPEN_TODAY = "open-today";
    public static final String ACTION_OPEN_TASKS = "open-tasks";
    public static final String ACTION_OPEN_DAY = "open-day";
    /** With ACTION_OPEN_DAY: the day (its local midnight, ms). */
    public static final String EXTRA_DAY = "org.ncbudd.daybook.daybookDay";

    /** Lower than this (dp), a widget with the full header has no room for two events under it. */
    static final int LOW_DP = 150;

    /** Whether a widget this high gets the one-line header. 0: the launcher has not said. */
    static boolean low(int heightDp) {
        return heightDp > 0 && heightDp < LOW_DP;
    }

    /** Whether widget {@code id} is a low one: few rows, or the short rows of a small or near-square screen. */
    static boolean low(Context context, int id) {
        try {
            Bundle size = AppWidgetManager.getInstance(context).getAppWidgetOptions(id);
            // Of the two heights the launcher gives, the larger is the one with the phone upright.
            return size != null && low(size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0));
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** The widget was given another size: it may have become a low one, or stopped being one. */
    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle size) {
        refreshOne(context, id);
    }

    @Override
    public void onDeleted(Context context, int[] ids) {
        for (int id : ids) WidgetOptions.remove(context, id);
    }

    @Override
    public void onDisabled(Context context) {
        WidgetTicker.cancel(context);
    }

    /**
     * Daybook: the redraw alarm (WidgetTicker) and a change of the date, the
     * clock or the zone redraw every widget: its heading, its "Today" and its
     * finished events are only true for the moment they were drawn.
     */
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (WidgetTicker.ACTION_TICK.equals(action) || Intent.ACTION_DATE_CHANGED.equals(action)
            || Intent.ACTION_TIME_CHANGED.equals(action) || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            // The cached zone may still be the old one in this process.
            if (Intent.ACTION_TIMEZONE_CHANGED.equals(action)) TimeZone.setDefault(null);
            refresh(context);
            // If all widgets are gone, refresh returns early without re-arming; cancel any leftover tick.
            if (!hasWidgets(context)) WidgetTicker.cancel(context);
            return;
        }
        super.onReceive(context, intent);
    }

    /** Draws one widget again, after its settings changed (or were chosen: a new widget may get no onUpdate before that). */
    public static void refreshOne(Context context, int id) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return;
        manager.updateAppWidget(id, views(context, id));
        manager.notifyAppWidgetViewDataChanged(new int[] {id}, R.id.widget_list);
        WidgetTicker.arm(context);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(context, id));
        manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list);
        WidgetTicker.arm(context);
    }

    /** Draws every widget again: the agenda changed, an event ended, or the day did. */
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
        // The agenda may have gained or lost an event ending today; arm does not refresh.
        WidgetTicker.arm(context);
    }

    private static RemoteViews views(Context context, int id) {
        RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.daybook_widget);
        WidgetOptions options = WidgetOptions.load(context, id);
        WidgetLook look = WidgetLook.of(context, options);
        Date now = new Date();
        v.setTextViewText(R.id.widget_weekday, new SimpleDateFormat("EEEE", Locale.getDefault()).format(now));
        header(context, v, now, low(context, id));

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

    /** The date: on two lines, or on one in a low widget. Sets everything both ways, as the launcher draws over the views it has. */
    private static void header(Context context, RemoteViews v, Date now, boolean low) {
        v.setViewVisibility(R.id.widget_weekday, low ? View.GONE : View.VISIBLE);
        v.setTextViewText(R.id.widget_date, new SimpleDateFormat(low ? "EEE, MMM d" : "MMMM d", Locale.getDefault()).format(now));
        v.setTextViewTextSize(R.id.widget_date, TypedValue.COMPLEX_UNIT_SP, low ? 16 : 20);
        float dp = context.getResources().getDisplayMetrics().density;
        int above = Math.round((low ? 2 : 10) * dp);
        // setViewPadding does not turn around for a language written from right to left.
        boolean rtl = context.getResources().getConfiguration().getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
        int start = Math.round(16 * dp);
        int end = Math.round(10 * dp);
        v.setViewPadding(R.id.widget_header, rtl ? end : start, above, rtl ? start : end, above);
    }

    /** The look and background a widget is set to (WidgetOptions). */
    private static void style(RemoteViews v, WidgetOptions options, WidgetLook look) {
        if (look != null) {
            v.setImageViewResource(R.id.widget_bg, look.background);
            look.setTextColor(v, R.id.widget_weekday, look.accent, look.accentRes);
            look.setTextColor(v, R.id.widget_date, look.text, look.textRes);
            look.setTextColor(v, R.id.widget_empty, look.textWeak, look.textWeakRes);
            v.setInt(R.id.widget_add, "setBackgroundResource", look.addBackground);
            v.setImageViewResource(R.id.widget_add, R.drawable.widget_add_icon_plain);
            look.setColorFilter(v, R.id.widget_add, look.accentContrast, look.accentContrastRes);
        }
        v.setInt(R.id.widget_bg, "setImageAlpha", Math.round(options.opacity * 255 / 100f));
        // A see-through widget has no header band: it would sit on the wallpaper alone.
        if (options.opacity < 100) v.setInt(R.id.widget_header, "setBackgroundColor", 0);
        else if (look != null) v.setInt(R.id.widget_header, "setBackgroundResource", look.header);
    }

    /** The template of the list's taps (WidgetActionActivity): the row's fill-in says open an item, open a day, or mark a task done. */
    static Intent actionTarget(Context context) {
        return new Intent(context, WidgetActionActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
    }

    static Intent openApp(Context context) {
        return new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }
}
