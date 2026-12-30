package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Daybook: how one agenda widget on the home screen is set up
 * (WidgetConfigActivity): how many days it shows, whether tasks and places
 * are in it, which calendars, its look and background, and what its + does.
 * Kept per widget id; nothing in it names an event.
 */
public final class WidgetOptions {
    private static final String PREFS = "daybook_widgets";

    public static final int[] DAY_CHOICES = {1, 3, 7, 15};
    public static final int[] OPACITY_CHOICES = {100, 85, 60, 35, 0};

    public static final String LOOK_SYSTEM = "system";
    public static final String LOOK_LIGHT = "light";
    public static final String LOOK_DARK = "dark";
    /** Daybook: Android 12+ dynamic palette from the wallpaper (follows light/dark and wallpaper changes). */
    public static final String LOOK_PHONE = "phone";

    public static final String ADD_EVENT = "event";
    public static final String ADD_TASK = "task";
    public static final String ADD_NONE = "none";

    /** Days from today, today included: 1 (today only) to 15 (today and 14 days ahead; a saved 14 reads as 15). */
    public final int days;
    public final boolean tasks;
    public final boolean places;
    /** The calendars it shows; null for all that the app shows. */
    public final Set<String> calendars;
    public final String look;
    /** The background's opacity in percent (0: none, over the wallpaper). */
    public final int opacity;
    public final String add;

    public WidgetOptions(int days, boolean tasks, boolean places, Set<String> calendars, String look, int opacity, String add) {
        this.days = clampDays(days);
        this.tasks = tasks;
        this.places = places;
        this.calendars = calendars == null ? null : Collections.unmodifiableSet(new LinkedHashSet<>(calendars));
        this.look = LOOK_LIGHT.equals(look) || LOOK_DARK.equals(look) || LOOK_PHONE.equals(look) ? look : LOOK_SYSTEM;
        this.opacity = Math.max(0, Math.min(100, opacity));
        this.add = ADD_TASK.equals(add) || ADD_NONE.equals(add) ? add : ADD_EVENT;
    }

    /** What a widget nobody set up shows: the week, with tasks, as before. */
    public static WidgetOptions defaults() {
        return new WidgetOptions(7, true, false, null, LOOK_SYSTEM, 100, ADD_EVENT);
    }

    static int clampDays(int days) {
        return Math.max(1, Math.min(AgendaStore.DAYS, days == 14 ? 15 : days));
    }

    /**
     * The calendars a settings screen saves. {@code all}: the "all calendars" box is ticked. When the
     * list of calendars has not been read (yet, or at all), there are no boxes to read: the choice
     * the widget had is kept, not turned into "all". Null for all.
     */
    static Set<String> chosenCalendars(boolean all, boolean listed, java.util.List<String> ids, java.util.List<Boolean> ticked, Set<String> before) {
        if (all) return null;
        if (!listed) return before;
        Set<String> chosen = new LinkedHashSet<>();
        for (int i = 0; i < ids.size(); i++) if (ticked.get(i)) chosen.add(ids.get(i));
        // Everything ticked is all of them, also those added later.
        return chosen.size() == ids.size() ? null : chosen;
    }

    public boolean shows(String calendar) {
        return calendars == null || calendars.contains(calendar);
    }

    public JSONObject toJson() throws JSONException {
        JSONObject o = new JSONObject();
        o.put("days", days);
        o.put("tasks", tasks);
        o.put("places", places);
        if (calendars != null) {
            JSONArray arr = new JSONArray();
            for (String c : calendars) arr.put(c);
            o.put("calendars", arr);
        }
        o.put("look", look);
        o.put("opacity", opacity);
        o.put("add", add);
        return o;
    }

    public static WidgetOptions fromJson(JSONObject o) {
        if (o == null) return defaults();
        Set<String> calendars = null;
        JSONArray arr = o.optJSONArray("calendars");
        if (arr != null) {
            calendars = new LinkedHashSet<>();
            for (int i = 0; i < arr.length(); i++) {
                String c = arr.optString(i, "");
                if (!c.isEmpty()) calendars.add(c);
            }
        }
        return new WidgetOptions(o.optInt("days", 7), o.optBoolean("tasks", true), o.optBoolean("places", false), calendars,
            o.optString("look", LOOK_SYSTEM), o.optInt("opacity", 100), o.optString("add", ADD_EVENT));
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static WidgetOptions load(Context context, int widgetId) {
        String text = prefs(context).getString("w" + widgetId, null);
        if (text == null) return defaults();
        try {
            return fromJson(new JSONObject(text));
        } catch (JSONException e) {
            return defaults();
        }
    }

    public static void save(Context context, int widgetId, WidgetOptions options) {
        try {
            prefs(context).edit().putString("w" + widgetId, options.toJson().toString()).apply();
        } catch (JSONException ignored) {
            // Nothing that cannot be written.
        }
    }

    public static void remove(Context context, int widgetId) {
        prefs(context).edit().remove("w" + widgetId).apply();
    }
}
