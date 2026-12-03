package org.ncbudd.daybook;

/**
 * Daybook: the parts of Android's calendar intents that need checking, kept free
 * of Android classes so they can be unit tested. Other apps send these when a
 * date is tapped in a message or an email ("Add to calendar", INSERT with
 * CalendarContract extras) or when they want the calendar at a time (VIEW
 * content://com.android.calendar/time/&lt;ms&gt;). Anything another app sends only
 * fills in a new event for the user to look at and save, or opens a day.
 */
final class CalendarIntents {

    static final String CALENDAR_AUTHORITY = "com.android.calendar";

    /** Longest text taken from another app per field; the rest is cut. */
    static final int MAX_TITLE = 500;
    static final int MAX_LOCATION = 500;
    static final int MAX_DESCRIPTION = 10_000;

    /** 1900-01-01 and 2200-01-01 UTC: anything outside is a mistake, not a date. */
    static final long MIN_MS = -2208988800000L;
    static final long MAX_MS = 7258118400000L;

    private CalendarIntents() {}

    static boolean plausibleTime(long ms) {
        return ms > MIN_MS && ms < MAX_MS;
    }

    /**
     * The time in a {@code /time/<ms>} path of {@code content://com.android.calendar},
     * or -1 when the path is anything else.
     */
    static long timeFromPath(String path) {
        if (path == null) return -1;
        String p = path;
        while (p.endsWith("/")) p = p.substring(0, p.length() - 1);
        if (!p.startsWith("/time/")) return -1;
        String digits = p.substring("/time/".length());
        if (digits.isEmpty() || digits.length() > 15) return -1;
        for (int i = 0; i < digits.length(); i++) {
            if (digits.charAt(i) < '0' || digits.charAt(i) > '9') return -1;
        }
        long ms = Long.parseLong(digits);
        return plausibleTime(ms) ? ms : -1;
    }

    /** {@code text} trimmed and cut to {@code max} characters; null when empty. */
    static String clean(Object text, int max) {
        if (!(text instanceof CharSequence)) return null;
        String s = text.toString().trim();
        if (s.isEmpty()) return null;
        if (s.length() > max) {
            int end = max;
            // Never cut a surrogate pair in half.
            if (Character.isHighSurrogate(s.charAt(end - 1))) end--;
            s = s.substring(0, end);
        }
        return s;
    }
}
