package org.ncbudd.daybook.reminders;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Daybook: the coming days as the home-screen widget and the morning summary
 * show them: events and open tasks from today on, two weeks ahead. The app
 * writes it whenever its data changes (RemindersPlugin.setAgenda), and the
 * background refresh writes what it fetched from the server every half hour
 * (ReminderSyncWorker), keeping what it did not fetch. Titles and places are
 * the user's: kept in the encrypted vault, like the reminders.
 */
public final class AgendaStore {
    private static final String VAULT_AGENDA = "daybook.agenda";
    /** More items than this is not a week of a real calendar; the rest is left out. */
    static final int MAX_ITEMS = 800;
    /** How far ahead the agenda reaches, in days from the start of today (a widget shows up to 15: today and 14 days ahead). */
    public static final int DAYS = 15;
    private static final String VAULT_CALENDARS = "daybook.agendaCalendars";
    private static final Object LOCK = new Object();
    private static List<Item> cached;
    /** When the app last wrote the agenda, in this process (one that ended took its refresh with it). */
    private static long appWroteAt;

    private AgendaStore() {}

    /** One event (instance) or task. Times in ms; an all-day item's are local midnights. */
    public static final class Item {
        public final String title;
        public final long start;
        public final long end;
        public final boolean allDay;
        public final boolean task;
        /** The calendar's colour as the app has it ("#9c4219"), or empty. */
        public final String color;
        public final String place;
        /** The calendar it comes from: what a refresh of that calendar replaces. */
        public final String calendar;
        /** Daybook: the item's UID (for a task, what the widget's check marks done); empty in a row stored by an earlier version. */
        public final String uid;
        /** Daybook: its times follow the wall clock (a day, or a time that names no zone). */
        public final boolean floating;
        /**
         * Daybook: the time zone a floating item's times were worked out in (the device's when it was
         * written): Done must name that one, not the zone the device has when the check is tapped.
         * Empty when the item is not floating.
         */
        public final String zone;

        public Item(String title, long start, long end, boolean allDay, boolean task, String color, String place, String calendar) {
            this(title, start, end, allDay, task, color, place, calendar, "", false);
        }

        public Item(String title, long start, long end, boolean allDay, boolean task, String color, String place, String calendar, String uid, boolean floating) {
            this(title, start, end, allDay, task, color, place, calendar, uid, floating, null);
        }

        public Item(String title, long start, long end, boolean allDay, boolean task, String color, String place, String calendar, String uid, boolean floating, String zone) {
            this.title = title == null ? "" : Reminder.clip(title, Reminder.MAX_TITLE);
            this.start = start;
            this.end = Math.max(start, end);
            this.allDay = allDay;
            this.task = task;
            this.color = color == null ? "" : color;
            this.place = place == null ? "" : Reminder.clip(place, Reminder.MAX_TITLE);
            this.calendar = calendar == null ? "" : calendar;
            this.uid = uid == null || uid.length() > Reminder.MAX_KEY ? "" : uid;
            this.floating = floating;
            this.zone = !this.floating ? "" : zone == null || zone.isEmpty() ? java.util.TimeZone.getDefault().getID() : zone;
        }

        /** The start (a task's due time) and the end on today's clock, after a change of time zone too. */
        long startNow() {
            return ReminderStore.inZone(start, floating, zone, java.util.TimeZone.getDefault());
        }

        long endNow() {
            return ReminderStore.inZone(end, floating, zone, java.util.TimeZone.getDefault());
        }

        /** Whether the widget can offer a check for it: a task that says which task it is. */
        public boolean completable() {
            return task && !uid.isEmpty() && !calendar.isEmpty();
        }

        JSONObject toJson() throws JSONException {
            JSONObject o = new JSONObject();
            o.put("title", title);
            o.put("start", start);
            o.put("end", end);
            if (allDay) o.put("allDay", true);
            if (task) o.put("task", true);
            if (!color.isEmpty()) o.put("color", color);
            if (!place.isEmpty()) o.put("place", place);
            o.put("cal", calendar);
            if (!uid.isEmpty()) o.put("uid", uid);
            if (floating) o.put("floating", true);
            if (!zone.isEmpty()) o.put("zone", zone);
            return o;
        }

        static Item fromJson(JSONObject o) {
            if (o == null || !o.has("start")) return null;
            long start = o.optLong("start");
            return new Item(o.optString("title"), start, o.optLong("end", start), o.optBoolean("allDay"), o.optBoolean("task"), o.optString("color"), o.optString("place"), o.optString("cal"), o.optString("uid"), o.optBoolean("floating"), o.optString("zone"));
        }
    }

    /**
     * Daybook: {@code items} without the task the widget's check (or a notification's Done)
     * marked done, until the app has dealt with it: a repeating task is still open on the server
     * with its old date, and would otherwise come back with the next refresh.
     * {@code pending}: PendingDone.peek, each {id, cal, uid, due?}.
     */
    static List<Item> withoutDone(List<Item> items, JSONArray pending) {
        if (pending == null || pending.length() == 0) return items;
        List<Item> out = new ArrayList<>(items.size());
        for (Item item : items) if (!isPending(item, pending)) out.add(item);
        return out;
    }

    private static boolean isPending(Item item, JSONArray pending) {
        if (!item.completable()) return false;
        long itemDue = item.floating
            ? ReminderStore.inZone(item.start, true, item.zone, java.util.TimeZone.getDefault())
            : item.start;
        for (int i = 0; i < pending.length(); i++) {
            JSONObject o = pending.optJSONObject(i);
            if (o == null || !item.calendar.equals(o.optString("cal")) || !item.uid.equals(o.optString("uid"))) continue;
            if (!o.has("due") || o.optLong("due") == itemDue) return true;
        }
        return false;
    }

    /** The widget list without {@code gone}: the same task of the same calendar at the same due time (in today's zone). */
    static List<Item> without(List<Item> items, String calendar, String uid, long due) {
        java.util.TimeZone now = java.util.TimeZone.getDefault();
        List<Item> out = new ArrayList<>(items.size());
        for (Item item : items) {
            if (item.completable() && item.calendar.equals(calendar) && item.uid.equals(uid)) {
                long itemDue = ReminderStore.inZone(item.start, item.floating, item.zone, now);
                if (due == Reminder.NO_START || itemDue == due) continue;
            }
            out.add(item);
        }
        return out;
    }

    /**
     * Daybook: a task marked done from the widget leaves the agenda at once, before the server has
     * been asked; the next refresh puts it back if the Done never went through (and the task is
     * still open then).
     */
    public static void removeTask(Context context, String calendar, String uid, long due) {
        synchronized (LOCK) {
            List<Item> now = read(context);
            List<Item> next = without(now, calendar, uid, due);
            if (next.size() != now.size()) store(context, next);
        }
        AgendaWidgetProvider.refresh(context);
    }

    static List<Item> parse(JSONArray arr) {
        List<Item> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length() && out.size() < MAX_ITEMS; i++) {
            Item item = Item.fromJson(arr.optJSONObject(i));
            if (item != null) out.add(item);
        }
        sort(out);
        return out;
    }

    static void sort(List<Item> items) {
        Collections.sort(items, (a, b) -> {
            if (a.start != b.start) return Long.compare(a.start, b.start);
            if (a.allDay != b.allDay) return a.allDay ? -1 : 1;
            return a.title.compareTo(b.title);
        });
    }

    /** Everything, sorted by time; empty when nothing was written or the vault cannot be read now. */
    public static List<Item> read(Context context) {
        synchronized (LOCK) {
            if (cached != null) return new ArrayList<>(cached);
            try {
                String json = SecretVault.get(context).getString(VAULT_AGENDA);
                cached = json == null ? new ArrayList<>() : parse(new JSONObject(json).optJSONArray("items"));
            } catch (VaultException | JSONException e) {
                return new ArrayList<>();
            }
            return new ArrayList<>(cached);
        }
    }

    /** Replaces everything (the app, which knows every calendar). */
    public static void write(Context context, List<Item> items) {
        synchronized (LOCK) {
            noteAppWrite(System.currentTimeMillis());
            store(context, items);
        }
        AgendaWidgetProvider.refresh(context);
    }

    static void noteAppWrite(long at) {
        synchronized (LOCK) {
            appWroteAt = at;
        }
    }

    /** Whether the app wrote the agenda after {@code since}: it knows more than a download begun then (a task just ticked off). */
    static boolean appWroteAfter(long since) {
        synchronized (LOCK) {
            return appWroteAt > since;
        }
    }

    /**
     * The background refresh: the items of the calendars in {@code fresh}
     * replace theirs; those of any other calendar (one that failed, one only
     * on the device) stay as the app last wrote them, and so do the items in
     * {@code waiting} (UIDs by calendar): their changes are not on the server yet.
     * Nothing changes when the app wrote after {@code since}, when the refresh began.
     */
    static void replaceCalendars(Context context, Map<String, List<Item>> fresh, Map<String, Set<String>> waiting, long since) {
        synchronized (LOCK) {
            if (appWroteAfter(since)) return;
            store(context, merged(read(context), fresh, waiting));
        }
        AgendaWidgetProvider.refresh(context);
    }

    static List<Item> merged(List<Item> current, Map<String, List<Item>> fresh) {
        return merged(current, fresh, Collections.emptyMap());
    }

    static List<Item> merged(List<Item> current, Map<String, List<Item>> fresh, Map<String, Set<String>> waiting) {
        Set<String> replaced = fresh.keySet();
        List<Item> next = new ArrayList<>();
        for (Item item : current) if (!replaced.contains(item.calendar) || waits(item, waiting)) next.add(item);
        for (Collection<Item> items : fresh.values()) for (Item item : items) if (!waits(item, waiting)) next.add(item);
        sort(next);
        return next.size() > MAX_ITEMS ? new ArrayList<>(next.subList(0, MAX_ITEMS)) : next;
    }

    private static boolean waits(Item item, Map<String, Set<String>> waiting) {
        Set<String> uids = waiting.get(item.calendar);
        return uids != null && !item.uid.isEmpty() && uids.contains(item.uid);
    }

    /** Daybook: a calendar the app shows, for the widget's choice of calendars. */
    public static final class Cal {
        public final String id;
        public final String name;
        public final String color;

        public Cal(String id, String name, String color) {
            this.id = id == null ? "" : id;
            this.name = name == null ? "" : Reminder.clip(name, Reminder.MAX_TITLE);
            this.color = color == null ? "" : color;
        }
    }

    static List<Cal> parseCalendars(JSONArray arr) {
        List<Cal> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length() && out.size() < 200; i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null || o.optString("id").isEmpty()) continue;
            out.add(new Cal(o.optString("id"), o.optString("name"), o.optString("color")));
        }
        return out;
    }

    /** The calendars the app shows, as it last said (names are the user's: in the vault). */
    public static List<Cal> readCalendars(Context context) {
        try {
            String json = SecretVault.get(context).getString(VAULT_CALENDARS);
            return json == null ? new ArrayList<>() : parseCalendars(new JSONArray(json));
        } catch (VaultException | JSONException e) {
            return new ArrayList<>();
        }
    }

    public static void writeCalendars(Context context, List<Cal> calendars) {
        JSONArray arr = new JSONArray();
        try {
            for (Cal c : calendars) arr.put(new JSONObject().put("id", c.id).put("name", c.name).put("color", c.color));
            SecretVault.get(context).putString(VAULT_CALENDARS, arr.toString());
        } catch (JSONException | VaultException e) {
            // The choice offers what it had.
        }
    }

    private static void store(Context context, List<Item> items) {
        List<Item> kept = withoutDone(items, PendingDone.peek(context));
        List<Item> list = new ArrayList<>(kept.size() > MAX_ITEMS ? kept.subList(0, MAX_ITEMS) : kept);
        sort(list);
        JSONArray arr = new JSONArray();
        try {
            for (Item item : list) arr.put(item.toJson());
            JSONObject root = new JSONObject();
            root.put("items", arr);
            root.put("updatedAt", System.currentTimeMillis());
            SecretVault.get(context).putString(VAULT_AGENDA, root.toString());
            cached = list;
        } catch (JSONException | VaultException e) {
            // Kept as it was; the next write tries again.
        }
    }
}
