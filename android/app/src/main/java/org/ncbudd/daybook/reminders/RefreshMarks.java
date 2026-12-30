package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

import org.ncbudd.daybook.util.Encoding;
import org.ncbudd.daybook.vault.KeyValues;
import org.ncbudd.daybook.vault.SharedPrefsValues;

/**
 * Daybook: what the last whole download of each calendar was made from and
 * what became of it, so that the background refresh leaves out a calendar that
 * has not changed. Two things have to be as they were: the fingerprint (the
 * server's word on the calendar's state, and all else the result depends on)
 * and what the phone holds of the calendar. One the app or a Done has written
 * since, or whose reminders are gone, is downloaded again. The day is part of
 * the fingerprint, so every calendar is downloaded at least once a day.
 *
 * Only digests are kept, and times: nothing here names a server or an item.
 */
final class RefreshMarks {
    /** The two results of a download that are remembered apart: the reminders with the agenda, and the copy in the phone's calendar. */
    static final String REMINDERS = "reminders";
    static final String PHONE_CALENDAR = "phoneCalendar";

    private static final String PREFS = "daybook_refresh_marks";
    private static final String KEY = "marks";
    /** A mark is of no use after its day; one of a calendar that is gone is dropped after this long. */
    private static final long KEEP_MS = 3L * 24 * 3600 * 1000;
    /** Of a calendar's configuration: what does not change the events in it (the password), and the changes that wait to be sent, which are asked about apart. */
    private static final List<String> NOT_ASKED = Arrays.asList("password", "pending", "pendingSince", "waiting");
    /** One lock for the process: two runs may write at the same time. */
    private static final Object LOCK = new Object();

    /** When the refresh began of which the agenda holds a calendar's items, whole and untouched; 0 when it does not (AgendaStore.wholeSince). */
    interface Agenda {
        long wholeSince(String calendar);
    }

    private final KeyValues prefs;
    private final long appVersion;
    final Agenda agenda;
    private final Map<String, JSONObject> staged = new HashMap<>();

    RefreshMarks(KeyValues prefs, long appVersion, Agenda agenda) {
        this.prefs = prefs;
        this.appVersion = appVersion;
        this.agenda = agenda;
    }

    static RefreshMarks open(Context context) {
        return new RefreshMarks(new SharedPrefsValues(context, PREFS), appVersion(context), calendar -> AgendaStore.wholeSince(context, calendar));
    }

    /** The installed app's version code, or 0 when it cannot be read. */
    @SuppressWarnings("deprecation")
    static long appVersion(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            return 0;
        }
    }

    /**
     * Of everything the result of a download depends on: the server's
     * {@code state}, the day, the zone, the language of the texts, this
     * version of the app, the calendar as the app describes it and
     * {@code more}. Null without a state: nothing can be told then.
     */
    String fingerprint(String state, long dayStart, JSONObject calendar, Object... more) {
        if (state == null) return null;
        JSONArray all = new JSONArray().put(state).put(dayStart).put(TimeZone.getDefault().getID()).put(Locale.getDefault().toLanguageTag()).put(appVersion);
        List<String> names = new ArrayList<>();
        for (Iterator<String> it = calendar.keys(); it.hasNext(); ) {
            String name = it.next();
            if (!NOT_ASKED.contains(name)) names.add(name);
        }
        for (String name : names) all.put(name).put(String.valueOf(calendar.opt(name)));
        for (Object o : more) all.put(String.valueOf(o));
        return sha256(all.toString());
    }

    /**
     * Whether the calendar's last download was made from {@code fingerprint},
     * and the phone still holds what it held then ({@code held}; null: nothing
     * of that kind). Not after the clock was set back: the reminders between
     * the time it is now and the time it was then were left out as past.
     */
    boolean unchanged(String kind, String calendar, String fingerprint, String held) {
        JSONObject mark = fingerprint == null || held == null ? null : load().optJSONObject(id(kind, calendar));
        return mark != null && fingerprint.equals(mark.optString("of")) && held.equals(mark.optString("held")) && mark.optLong("at") <= System.currentTimeMillis();
    }

    /** The number remembered with the calendar's last download. */
    int count(String kind, String calendar) {
        JSONObject mark = load().optJSONObject(id(kind, calendar));
        return mark == null ? 0 : mark.optInt("count");
    }

    /** To be remembered by {@link #commit}, once all that hangs on the download has been done. Nothing without a fingerprint. */
    void stage(String kind, String calendar, String fingerprint, String held, int count) {
        if (fingerprint == null || held == null) return;
        try {
            staged.put(id(kind, calendar), new JSONObject().put("of", fingerprint).put("held", held).put("count", count).put("at", System.currentTimeMillis()));
        } catch (JSONException e) {
            // Not remembered: downloaded again next time.
        }
    }

    /** What was staged is not to be remembered, by a later {@link #commit} either. */
    void discard() {
        staged.clear();
    }

    void commit() {
        if (staged.isEmpty()) return;
        synchronized (LOCK) {
            JSONObject all = load();
            long now = System.currentTimeMillis();
            List<String> old = new ArrayList<>();
            for (Iterator<String> it = all.keys(); it.hasNext(); ) {
                String id = it.next();
                JSONObject mark = all.optJSONObject(id);
                if (mark == null || Math.abs(now - mark.optLong("at")) > KEEP_MS) old.add(id);
            }
            for (String id : old) all.remove(id);
            try {
                for (Map.Entry<String, JSONObject> e : staged.entrySet()) all.put(e.getKey(), e.getValue());
            } catch (JSONException e) {
                return;
            }
            prefs.putString(KEY, all.toString());
        }
        staged.clear();
    }

    void forget(String kind, String calendar) {
        synchronized (LOCK) {
            JSONObject all = load();
            if (all.remove(id(kind, calendar)) != null) prefs.putString(KEY, all.toString());
        }
    }

    private JSONObject load() {
        String json = prefs.getString(KEY);
        try {
            return json == null ? new JSONObject() : new JSONObject(json);
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    /** A calendar's key contains the server's address and the user's name. */
    private static String id(String kind, String calendar) {
        return kind + ":" + sha256(calendar);
    }

    private static String sha256(String text) {
        try {
            return Encoding.hex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
