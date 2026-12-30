package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

import org.ncbudd.daybook.R;

/** Daybook: the list of the home-screen widget (AgendaWidgetProvider): the coming week, a heading per day. */
public class AgendaWidgetService extends RemoteViewsService {

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new Factory(getApplicationContext(), intent.getIntExtra(android.appwidget.AppWidgetManager.EXTRA_APPWIDGET_ID, android.appwidget.AppWidgetManager.INVALID_APPWIDGET_ID));
    }

    /** A line of the list: a day's heading, or an item under it. */
    static final class Row {
        final String heading;
        final String time;
        final String title;
        final String color;
        final boolean task;
        final boolean overdue;
        /** Daybook: the place below the title (when the widget shows places), or empty. */
        final String place;
        /** Daybook: the day it is listed under (local midnight), which a tap on a heading or an unnamed row opens. */
        final long day;
        /** Daybook: the item's calendar and UID (for tapping to open it, and for a task's check); empty on a heading or an older row. */
        final String calendar;
        final String uid;
        /** Daybook: the item's own start (a task's due time) on today's clock, for OpenItem; {@link Reminder#NO_START} when unnamed. */
        final long start;
        /** Daybook: for a task's check: the stored due time, whether it follows the wall clock, and the zone it was worked out in (see AgendaStore.Item#zone). */
        final long due;
        final boolean floating;
        final String zone;

        private Row(String heading, String time, String title, String color, boolean task, boolean overdue, String place, long day) {
            this(heading, time, title, color, task, overdue, place, day, "", "", Reminder.NO_START, 0, false, "");
        }

        private Row(String heading, String time, String title, String color, boolean task, boolean overdue, String place, long day,
                    String calendar, String uid, long start, long due, boolean floating, String zone) {
            this.heading = heading;
            this.time = time;
            this.title = title;
            this.color = color;
            this.task = task;
            this.overdue = overdue;
            this.place = place == null ? "" : place;
            this.day = day;
            this.calendar = calendar == null ? "" : calendar;
            this.uid = uid == null ? "" : uid;
            this.start = start;
            this.due = due;
            this.floating = floating;
            this.zone = zone == null ? "" : zone;
        }

        /** A task row; the check can mark it done when {@link #completable()} holds. */
        static Row task(String time, String title, String color, boolean overdue, long day, AgendaStore.Item item) {
            return task(time, title, color, overdue, day, item, item.startNow());
        }

        static Row task(String time, String title, String color, boolean overdue, long day, AgendaStore.Item item, long startNow) {
            boolean named = OpenItem.named(item.calendar, item.uid, startNow);
            return new Row(null, time, title, color, true, overdue, "", day, named ? item.calendar : "", named ? item.uid : "",
                named ? startNow : Reminder.NO_START, item.start, item.floating, item.zone);
        }

        /** An event row carrying the item's identity and start for tapping to open it. */
        static Row event(String time, String title, String color, String place, long day, AgendaStore.Item item) {
            return event(time, title, color, place, day, item, item.startNow());
        }

        static Row event(String time, String title, String color, String place, long day, AgendaStore.Item item, long startNow) {
            boolean named = OpenItem.named(item.calendar, item.uid, startNow);
            return new Row(null, time, title, color, false, false, place, day, named ? item.calendar : "", named ? item.uid : "",
                named ? startNow : Reminder.NO_START, 0, item.floating, item.zone);
        }

        boolean completable() {
            return task && !uid.isEmpty() && !calendar.isEmpty();
        }

        boolean opensItem() {
            return !isHeading() && OpenItem.named(calendar, uid, start);
        }

        static Row heading(String text) {
            return heading(text, 0);
        }

        static Row heading(String text, long day) {
            return new Row(text, null, null, null, false, false, "", day);
        }

        static Row item(String time, String title, String color, boolean task, boolean overdue) {
            return item(time, title, color, task, overdue, "", 0);
        }

        static Row item(String time, String title, String color, boolean task, boolean overdue, String place, long day) {
            return new Row(null, time, title, color, task, overdue, place, day);
        }

        boolean isHeading() {
            return heading != null;
        }
    }

    interface Words {
        String time(long millis);

        /** The heading of the day starting at {@code dayStart}, {@code index} days from today. */
        String day(long dayStart, int index);
    }

    /** At most this many lines; a widget is a glance. */
    static final int MAX_ROWS = 80;

    /**
     * The lines for {@code items} at {@code now}: today (with overdue tasks
     * and what is still to come), then each later day that has something.
     * Events over before now are left out.
     */
    static List<Row> rows(List<AgendaStore.Item> items, long now, Words words) {
        return rows(items, now, words, WidgetOptions.defaults());
    }

    /** As above, for a widget set up with {@code options}: its days, calendars, tasks and places. */
    static List<Row> rows(List<AgendaStore.Item> items, long now, Words words, WidgetOptions options) {
        List<Row> out = new ArrayList<>();
        long dayStart = ReminderSyncWorker.startOfDay(now);
        for (int d = 0; d < options.days && out.size() < MAX_ROWS; d++) {
            long from = ReminderSyncWorker.addDays(dayStart, d);
            long to = ReminderSyncWorker.addDays(dayStart, d + 1);
            List<Row> day = new ArrayList<>();
            for (AgendaStore.Item item : items) {
                if (!options.shows(item.calendar)) continue;
                String title = item.title.isEmpty() ? "(No title)" : item.title;
                if (item.task) {
                    if (!options.tasks) continue;
                    long due = item.startNow();
                    boolean overdue = due < dayStart;
                    if ((d == 0 && overdue) || (due >= from && due < to)) {
                        day.add(Row.task(overdue ? "Overdue" : item.allDay ? "Task" : words.time(due), title, item.color, overdue, from, item, due));
                    }
                    continue;
                }
                long start = item.startNow();
                long end = item.endNow();
                boolean inDay = start < to && (end > from || (end == start && start >= from));
                if (!inDay) continue;
                if (d == 0 && !item.allDay && end <= now && end > start) continue;
                boolean wholeDay = item.allDay || (start <= from && end >= to);
                String time = wholeDay ? "All day" : start < from ? "until " + words.time(end) : words.time(start);
                day.add(Row.event(time, title, item.color, options.places ? item.place : "", from, item, start));
            }
            if (day.isEmpty() && d > 0) continue;
            out.add(Row.heading(words.day(from, d), from));
            out.addAll(day);
        }
        return out.size() > MAX_ROWS ? new ArrayList<>(out.subList(0, MAX_ROWS)) : out;
    }

    /** What the list shows of {@code rows}: nothing when there is only today's heading; in a low widget without that heading, as the date is right above it. */
    static List<Row> shown(List<Row> rows, boolean low) {
        if (rows.size() <= 1) return java.util.Collections.emptyList();
        return low ? new ArrayList<>(rows.subList(1, rows.size())) : rows;
    }

    /** "#9c4219" (or "#rgb", "#rrggbbaa" as the app may write it) as a colour; the default when it is none. */
    static int parseColor(String css, int fallback) {
        if (css == null) return fallback;
        String hex = css.trim();
        if (!hex.startsWith("#")) return fallback;
        hex = hex.substring(1);
        try {
            if (hex.length() == 3) hex = "" + hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
            if (hex.length() == 8) hex = hex.substring(0, 6);
            if (hex.length() != 6) return fallback;
            return 0xFF000000 | Integer.parseInt(hex, 16);
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    static final class Factory implements RemoteViewsFactory {
        private static final class Snapshot {
            final List<Row> rows;
            final WidgetLook look;

            Snapshot(List<Row> rows, WidgetLook look) {
                this.rows = rows;
                this.look = look;
            }
        }

        private static final Snapshot EMPTY = new Snapshot(java.util.Collections.emptyList(), null);

        private final Context context;
        private final int widgetId;
        private volatile Snapshot snapshot = EMPTY;

        Factory(Context context, int widgetId) {
            this.context = context;
            this.widgetId = widgetId;
        }

        @Override
        public void onCreate() {}

        @Override
        public void onDataSetChanged() {
            DateFormat timeFormat = Clock.times(context);
            SimpleDateFormat dayFormat = new SimpleDateFormat("EEEE, MMM d", Locale.getDefault());
            WidgetOptions options = WidgetOptions.load(context, widgetId);
            WidgetLook look = WidgetLook.of(context, options);
            List<AgendaStore.Item> items = AgendaStore.read(context);
            // Not readable now: what is on screen stays, rather than an empty day.
            if (items == null) return;
            List<Row> rows = java.util.Collections.unmodifiableList(shown(rows(items, System.currentTimeMillis(), new Words() {
                @Override
                public String time(long millis) {
                    return timeFormat.format(new Date(millis));
                }

                @Override
                public String day(long dayStart, int index) {
                    if (index == 0) return "Today";
                    if (index == 1) return "Tomorrow";
                    return dayFormat.format(new Date(dayStart));
                }
            }, options), AgendaWidgetProvider.low(context, widgetId)));
            this.snapshot = new Snapshot(rows, look);
        }

        @Override
        public void onDestroy() {
            this.snapshot = EMPTY;
        }

        @Override
        public int getCount() {
            // None: the empty view shows instead.
            return this.snapshot.rows.size();
        }

        @Override
        public RemoteViews getViewAt(int position) {
            Snapshot s = this.snapshot;
            if (position < 0 || position >= s.rows.size()) return null;
            Row row = s.rows.get(position);
            WidgetLook look = s.look;
            if (row.isHeading()) {
                RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.daybook_widget_day);
                v.setTextViewText(R.id.widget_day, row.heading);
                if (look != null) look.setTextColor(v, R.id.widget_day, look.text, look.textRes);
                v.setOnClickFillInIntent(R.id.widget_day, tap(row));
                return v;
            }
            RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.daybook_widget_item);
            int parsed = parseColor(row.color, 0);
            if (parsed != 0) v.setInt(R.id.widget_item_color, "setColorFilter", parsed);
            else if (look != null) look.setColorFilter(v, R.id.widget_item_color, look.accent, look.accentRes);
            else v.setInt(R.id.widget_item_color, "setColorFilter", context.getColor(R.color.widget_accent));
            v.setImageViewResource(R.id.widget_item_color, row.task ? R.drawable.widget_dot_task : R.drawable.widget_dot_event);
            // A task that says which task it is gets a check to tap in place of its ring.
            boolean check = row.completable();
            v.setViewVisibility(R.id.widget_item_color, check ? android.view.View.GONE : android.view.View.VISIBLE);
            v.setViewVisibility(R.id.widget_item_check, check ? android.view.View.VISIBLE : android.view.View.GONE);
            if (check) {
                if (parsed != 0) v.setInt(R.id.widget_item_check, "setColorFilter", parsed);
                else if (look != null) look.setColorFilter(v, R.id.widget_item_check, look.accent, look.accentRes);
                else v.setInt(R.id.widget_item_check, "setColorFilter", context.getColor(R.color.widget_accent));
                v.setContentDescription(R.id.widget_item_check, context.getString(R.string.widget_task_done, row.title));
                v.setOnClickFillInIntent(R.id.widget_item_check, WidgetActions.fill(new Intent(),
                    WidgetActions.completeExtras(row.calendar, row.uid, row.due, row.floating, row.zone.isEmpty() ? java.util.TimeZone.getDefault().getID() : row.zone)));
            }
            v.setTextViewText(R.id.widget_item_time, row.time);
            if (look != null) {
                if (row.overdue) look.setTextColor(v, R.id.widget_item_time, look.danger, look.dangerRes);
                else look.setTextColor(v, R.id.widget_item_time, look.textWeak, look.textWeakRes);
            } else {
                v.setTextColor(R.id.widget_item_time, context.getColor(row.overdue ? R.color.widget_danger : R.color.widget_text_weak));
            }
            v.setTextViewText(R.id.widget_item_title, row.title);
            if (look != null) look.setTextColor(v, R.id.widget_item_title, look.text, look.textRes);
            boolean place = !row.place.isEmpty();
            v.setViewVisibility(R.id.widget_item_place, place ? android.view.View.VISIBLE : android.view.View.GONE);
            if (place) {
                v.setTextViewText(R.id.widget_item_place, row.place);
                if (look != null) look.setTextColor(v, R.id.widget_item_place, look.textWeak, look.textWeakRes);
                else v.setTextColor(R.id.widget_item_place, context.getColor(R.color.widget_text_weak));
            }
            v.setOnClickFillInIntent(R.id.widget_item, tap(row));
            return v;
        }

        /** What a tap on a row fills into the widget's template: open that item in the app, or its day for a heading or an unnamed row. */
        private static Intent tap(Row row) {
            return WidgetActions.fill(new Intent(), WidgetActions.tapExtras(row));
        }

        @Override
        public RemoteViews getLoadingView() {
            return null;
        }

        @Override
        public int getViewTypeCount() {
            return 2;
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public boolean hasStableIds() {
            return false;
        }
    }
}
