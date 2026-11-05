package pl.patrykpro.calendar.reminders;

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

import pl.patrykpro.calendar.R;

/** Daybook: the list of the home-screen widget (AgendaWidgetProvider): the coming week, a heading per day. */
public class AgendaWidgetService extends RemoteViewsService {

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new Factory(getApplicationContext());
    }

    /** A line of the list: a day's heading, or an item under it. */
    static final class Row {
        final String heading;
        final String time;
        final String title;
        final String color;
        final boolean task;
        final boolean overdue;

        private Row(String heading, String time, String title, String color, boolean task, boolean overdue) {
            this.heading = heading;
            this.time = time;
            this.title = title;
            this.color = color;
            this.task = task;
            this.overdue = overdue;
        }

        static Row heading(String text) {
            return new Row(text, null, null, null, false, false);
        }

        static Row item(String time, String title, String color, boolean task, boolean overdue) {
            return new Row(null, time, title, color, task, overdue);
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
        List<Row> out = new ArrayList<>();
        long dayStart = ReminderSyncWorker.startOfDay(now);
        for (int d = 0; d < AgendaStore.DAYS - 1 && out.size() < MAX_ROWS; d++) {
            long from = ReminderSyncWorker.addDays(dayStart, d);
            long to = ReminderSyncWorker.addDays(dayStart, d + 1);
            List<Row> day = new ArrayList<>();
            for (AgendaStore.Item item : items) {
                String title = item.title.isEmpty() ? "(No title)" : item.title;
                if (item.task) {
                    boolean overdue = item.start < dayStart;
                    if ((d == 0 && overdue) || (item.start >= from && item.start < to)) {
                        day.add(Row.item(overdue ? "Overdue" : item.allDay ? "Task" : words.time(item.start), title, item.color, true, overdue));
                    }
                    continue;
                }
                boolean inDay = item.start < to && (item.end > from || (item.end == item.start && item.start >= from));
                if (!inDay) continue;
                if (d == 0 && !item.allDay && item.end <= now && item.end > item.start) continue;
                boolean wholeDay = item.allDay || (item.start <= from && item.end >= to);
                String time = wholeDay ? "All day" : item.start < from ? "until " + words.time(item.end) : words.time(item.start);
                day.add(Row.item(time, title, item.color, false, false));
            }
            if (day.isEmpty() && d > 0) continue;
            out.add(Row.heading(words.day(from, d)));
            out.addAll(day);
        }
        return out.size() > MAX_ROWS ? new ArrayList<>(out.subList(0, MAX_ROWS)) : out;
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
        private final Context context;
        private List<Row> rows = new ArrayList<>();

        Factory(Context context) {
            this.context = context;
        }

        @Override
        public void onCreate() {}

        @Override
        public void onDataSetChanged() {
            DateFormat timeFormat = android.text.format.DateFormat.getTimeFormat(context);
            SimpleDateFormat dayFormat = new SimpleDateFormat("EEEE, MMM d", Locale.getDefault());
            rows = rows(AgendaStore.read(context), System.currentTimeMillis(), new Words() {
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
            });
        }

        @Override
        public void onDestroy() {
            rows = new ArrayList<>();
        }

        @Override
        public int getCount() {
            // Only a heading for today: nothing to show, so the empty view does.
            return rows.size() == 1 ? 0 : rows.size();
        }

        @Override
        public RemoteViews getViewAt(int position) {
            if (position < 0 || position >= rows.size()) return null;
            Row row = rows.get(position);
            if (row.isHeading()) {
                RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.daybook_widget_day);
                v.setTextViewText(R.id.widget_day, row.heading);
                v.setOnClickFillInIntent(R.id.widget_day, new Intent());
                return v;
            }
            RemoteViews v = new RemoteViews(context.getPackageName(), R.layout.daybook_widget_item);
            int fallback = context.getColor(R.color.widget_accent);
            v.setInt(R.id.widget_item_color, "setColorFilter", parseColor(row.color, fallback));
            v.setImageViewResource(R.id.widget_item_color, row.task ? R.drawable.widget_dot_task : R.drawable.widget_dot_event);
            v.setTextViewText(R.id.widget_item_time, row.time);
            v.setTextColor(R.id.widget_item_time, row.overdue ? context.getColor(R.color.widget_danger) : context.getColor(R.color.widget_text_weak));
            v.setTextViewText(R.id.widget_item_title, row.title);
            v.setOnClickFillInIntent(R.id.widget_item, new Intent());
            return v;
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
