package org.ncbudd.daybook.reminders;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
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
    /** By calendar, when the background refresh began whose items these are; the app's own are not in it. */
    private static Map<String, Long> cachedServerAt = Collections.emptyMap();
    /** The calendars whose items here are those of one background refresh, whole and untouched since, and when it began ({@link #wholeSince}). */
    private static Map<String, Long> cachedWhole = Collections.emptyMap();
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
     * marked done, until the app has dealt with it: one the phone left to the app is still open on
     * the server with its old date, and would otherwise come back with the next refresh.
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
            if (now == null) return;
            List<Item> next = without(now, calendar, uid, due);
            if (next.size() != now.size()) {
                // A Done that never goes through has to come back with the next refresh, though the server's calendar did not change.
                Map<String, Long> whole = new HashMap<>(cachedWhole);
                whole.remove(calendar);
                store(context, next, cachedServerAt, whole);
            }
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

    /** Everything, sorted by time; empty when nothing was written, null when the vault cannot be read now. */
    static List<Item> read(Context context) {
        return read(SecretVault.get(context));
    }

    static List<Item> read(SecretVault vault) {
        synchronized (LOCK) {
            if (cached != null) return new ArrayList<>(cached);
            try {
                String json = vault.getString(VAULT_AGENDA);
                JSONObject root = json == null ? new JSONObject() : new JSONObject(json);
                cachedServerAt = times(root.optJSONObject("serverAt"));
                cachedWhole = times(root.optJSONObject("whole"));
                cached = parse(root.optJSONArray("items"));
            } catch (VaultException e) {
                return null;
            } catch (JSONException e) {
                return new ArrayList<>();
            }
            return new ArrayList<>(cached);
        }
    }

    private static Map<String, Long> times(JSONObject o) {
        Map<String, Long> out = new HashMap<>();
        if (o == null) return out;
        Iterator<String> keys = o.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            out.put(key, o.optLong(key));
        }
        return out;
    }

    /**
     * Replaces everything (the app, which knows every calendar), but for the calendars ({@code shown}: those
     * the app shows) the background refresh read later than the app's copy of them ({@code copies}): of these
     * only the items changed in the app. Returns whether there was one, as ReminderStore.replaceAllSets.
     */
    static boolean write(Context context, List<Item> items, Set<String> shown, Map<String, AppCopy> copies) {
        boolean behind;
        synchronized (LOCK) {
            long now = System.currentTimeMillis();
            List<Item> stored = read(context);
            Map<String, List<Item>> kept = stored == null ? new HashMap<>() : newer(stored, cachedServerAt, shown, copies, now);
            Map<String, Set<String>> changed = new HashMap<>();
            Map<String, Long> serverAt = new HashMap<>();
            for (String calendar : kept.keySet()) {
                changed.put(calendar, copies.get(calendar).changed);
                serverAt.put(calendar, cachedServerAt.get(calendar));
            }
            behind = !kept.isEmpty();
            noteAppWrite(now);
            store(context, merged(items, kept, changed), serverAt, Collections.emptyMap());
        }
        AgendaWidgetProvider.refresh(context);
        return behind;
    }

    /** The stored items of each calendar shown that a refresh read later than the app's copy of it. */
    static Map<String, List<Item>> newer(List<Item> stored, Map<String, Long> serverAt, Set<String> shown, Map<String, AppCopy> copies, long now) {
        Map<String, List<Item>> out = new HashMap<>();
        for (Map.Entry<String, Long> e : serverAt.entrySet()) {
            AppCopy copy = copies.get(e.getKey());
            if (copy != null && shown.contains(e.getKey()) && copy.olderThan(e.getValue(), now)) out.put(e.getKey(), new ArrayList<>());
        }
        for (Item item : stored) if (out.containsKey(item.calendar)) out.get(item.calendar).add(item);
        return out;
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
            List<Item> current = read(context);
            // Not readable now: the items of the other calendars would be lost.
            if (current == null) return;
            List<Item> next = merged(current, fresh, waiting);
            Map<String, Long> serverAt = new HashMap<>(cachedServerAt);
            for (String calendar : fresh.keySet()) serverAt.put(calendar, since);
            store(context, next, serverAt, whole(cachedWhole, fresh.keySet(), waiting, since, next.size() >= MAX_ITEMS));
        }
        AgendaWidgetProvider.refresh(context);
    }

    /**
     * {@link #cachedWhole} after a refresh begun at {@code since} replaced the items of {@code fresh}: not those of a
     * calendar with changes still {@code waiting}, and of none when the list is {@code cut} at its longest.
     */
    static Map<String, Long> whole(Map<String, Long> was, Set<String> fresh, Map<String, Set<String>> waiting, long since, boolean cut) {
        Map<String, Long> out = new HashMap<>();
        if (cut) return out;
        out.putAll(was);
        for (String calendar : fresh) {
            Set<String> uids = waiting.get(calendar);
            if (uids == null || uids.isEmpty()) out.put(calendar, since);
            else out.remove(calendar);
        }
        return out;
    }

    /** When the background refresh began whose items of {@code calendar} the agenda holds, all of them and nothing else; 0 when it does not. */
    static long wholeSince(Context context, String calendar) {
        synchronized (LOCK) {
            Long since = read(context) == null ? null : cachedWhole.get(calendar);
            return since == null ? 0 : since;
        }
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

    private static void store(Context context, List<Item> items, Map<String, Long> serverAt, Map<String, Long> wholeBefore) {
        List<Item> kept = withoutDone(items, PendingDone.peek(context));
        Map<String, Long> whole = new HashMap<>(wholeBefore);
        if (kept.size() != items.size()) {
            Set<Item> left = new HashSet<>(kept);
            for (Item item : items) if (!left.contains(item)) whole.remove(item.calendar);
        }
        List<Item> list = new ArrayList<>(kept.size() > MAX_ITEMS ? kept.subList(0, MAX_ITEMS) : kept);
        sort(list);
        JSONArray arr = new JSONArray();
        try {
            for (Item item : list) arr.put(item.toJson());
            JSONObject root = new JSONObject();
            root.put("items", arr);
            root.put("updatedAt", System.currentTimeMillis());
            root.put("serverAt", new JSONObject(serverAt));
            root.put("whole", new JSONObject(whole));
            SecretVault.get(context).putString(VAULT_AGENDA, root.toString());
            cached = list;
            cachedServerAt = serverAt;
            cachedWhole = whole;
        } catch (JSONException | VaultException e) {
            // Kept as it was; the next write tries again.
        }
    }
}
