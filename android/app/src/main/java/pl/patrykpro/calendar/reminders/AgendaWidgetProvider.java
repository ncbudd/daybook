package pl.patrykpro.calendar.reminders;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

import pl.patrykpro.calendar.MainActivity;
import pl.patrykpro.calendar.R;

/**
 * Daybook: the home-screen widget. Today's date on top, with a + for a new
 * event, and the coming week below it (AgendaWidgetService), from the agenda
 * the app and the background refresh keep (AgendaStore). A tap on an item or
 * the date opens the app.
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
    public static final String EXTRA_ACTION = "pl.patrykpro.calendar.daybookAction";
    public static final String ACTION_NEW_EVENT = "new-event";

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(context, id));
        manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list);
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
        v.setPendingIntentTemplate(R.id.widget_list, PendingIntent.getActivity(context, 1, openApp(context), templateFlags));

        Intent add = openApp(context).putExtra(EXTRA_ACTION, ACTION_NEW_EVENT).setData(Uri.parse("daybook-widget://new-event"));
        v.setOnClickPendingIntent(R.id.widget_add, PendingIntent.getActivity(context, 2, add, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        return v;
    }

    static Intent openApp(Context context) {
        return new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }
}
