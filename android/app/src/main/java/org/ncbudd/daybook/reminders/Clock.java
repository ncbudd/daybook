package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.os.Build;

import java.text.DateFormat;
import java.text.SimpleDateFormat;
import java.util.Locale;

/**
 * Daybook: 12- or 24-hour times in the widget, the notifications and the morning summary, as in the
 * app: its own setting (Settings, General), and the phone's while that one is "automatic".
 */
public final class Clock {
    private static final String PREFS = "daybook_clock";
    private static final String KEY = "format";

    private Clock() {}

    /** What the app's setting says: "12h", "24h" or "auto". */
    static void save(Context context, String format) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, format).apply();
    }

    static boolean is24(Context context) {
        String own = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "auto");
        return is24(own, android.text.format.DateFormat.is24HourFormat(context));
    }

    static boolean is24(String own, boolean phone) {
        if ("24h".equals(own)) return true;
        return !"12h".equals(own) && phone;
    }

    static Locale locale(Context context) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
            ? context.getResources().getConfiguration().getLocales().get(0)
            : Locale.getDefault();
    }

    /** The pattern of a time of day, the hour unpadded: "9:00" rather than "09:00", as one says it. */
    static String pattern(Context context, Locale locale) {
        return RelativeWhen.unpadded(android.text.format.DateFormat.getBestDateTimePattern(locale, is24(context) ? "Hm" : "hm"));
    }

    static DateFormat times(Context context) {
        Locale locale = locale(context);
        return new SimpleDateFormat(pattern(context, locale), locale);
    }
}
