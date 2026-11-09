package pl.patrykpro.calendar.reminders;

import android.util.Xml;

import org.xmlpull.v1.XmlPullParser;

import java.io.IOException;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

import okhttp3.Credentials;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import pl.patrykpro.calendar.util.BoundedBody;
import pl.patrykpro.calendar.util.NoCredentials;

/**
 * Daybook: Done on a task's persistent notification, without opening the app:
 * the task is marked completed on the CalDAV server directly (TaskDoneWorker).
 * Only a plain task: a repeating one moves on to its next date, which is the
 * app's to work out, so it is left to the app ({@link Outcome#NEEDS_APP}).
 */
final class TaskCompleter {
    private static final String DAV = "DAV:";
    private static final String CALDAV = "urn:ietf:params:xml:ns:caldav";
    private static final MediaType XML = MediaType.parse("application/xml; charset=utf-8");
    private static final MediaType ICS = MediaType.parse("text/calendar; charset=utf-8");
    private static final long MAX_BODY = 2L * 1024 * 1024;

    enum Outcome {
        /** Marked completed on the server. */
        DONE,
        /** Nothing to do: the task is gone, done already, or moved on to another date. */
        ALREADY,
        /** A repeating task (or one this cannot change): the app does it when it next runs. */
        NEEDS_APP
    }

    private final OkHttpClient client;
    private final String auth;

    TaskCompleter(String username, String password, OkHttpClient client) {
        this.client = client;
        this.auth = Credentials.basic(username == null ? "" : username, password == null ? "" : password, StandardCharsets.UTF_8);
    }

    /** One task found on the server. */
    static final class Found {
        final String href;
        final String etag;
        final String ics;

        Found(String href, String etag, String ics) {
            this.href = href;
            this.etag = etag;
            this.ics = ics;
        }
    }

    /**
     * Marks the task {@code uid} completed, when it is still open and due at
     * {@code due}. Throws when the server cannot be reached or refuses (the
     * worker tries again later).
     */
    Outcome complete(String calendarUrl, String uid, long due, long now) throws IOException {
        HttpUrl base = NoCredentials.parse(calendarUrl);
        if (base == null) throw new IOException("Invalid calendar address");
        for (int attempt = 0; attempt < 2; attempt++) {
            Found found = find(base, uid);
            if (found == null) return Outcome.ALREADY;
            String state = check(found.ics, uid, due);
            if (state != null) return "already".equals(state) ? Outcome.ALREADY : Outcome.NEEDS_APP;
            String changed = markCompleted(found.ics, uid, now);
            if (changed == null) return Outcome.NEEDS_APP;
            HttpUrl target = base.resolve(found.href);
            if (target == null || !CalDavFetcher.sameOrigin(base, target)) throw new IOException("Task on another server");
            Request.Builder put = new Request.Builder()
                .url(target)
                .header("Authorization", auth)
                .put(RequestBody.create(changed.getBytes(StandardCharsets.UTF_8), ICS));
            if (found.etag != null && !found.etag.isEmpty()) put.header("If-Match", found.etag);
            try (Response res = client.newCall(put.build()).execute()) {
                if (res.isSuccessful()) return Outcome.DONE;
                // Changed in between (another device): read it again once.
                if (res.code() == 412) continue;
                throw new IOException("HTTP " + res.code());
            }
        }
        throw new IOException("The task kept changing");
    }

    private Found find(HttpUrl base, String uid) throws IOException {
        String body = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
            + "<c:calendar-query xmlns:d=\"DAV:\" xmlns:c=\"" + CALDAV + "\"><d:prop><d:getetag/><c:calendar-data/></d:prop>"
            + "<c:filter><c:comp-filter name=\"VCALENDAR\"><c:comp-filter name=\"VTODO\">"
            + "<c:prop-filter name=\"UID\"><c:text-match collation=\"i;octet\">" + escapeXml(uid) + "</c:text-match></c:prop-filter>"
            + "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>";
        Request request = new Request.Builder()
            .url(base)
            .header("Authorization", auth)
            .header("Depth", "1")
            .method("REPORT", RequestBody.create(body.getBytes(StandardCharsets.UTF_8), XML))
            .build();
        try (Response res = client.newCall(request).execute()) {
            if (res.code() != 207) throw new IOException("HTTP " + res.code());
            List<Found> all = parse(BoundedBody.read(res.body(), MAX_BODY));
            for (Found f : all) if (uid.equals(uidOf(f.ics))) return f;
            return null;
        }
    }

    static String escapeXml(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    /** The responses of a multistatus: href, etag and calendar data of each. */
    static List<Found> parse(String xml) throws IOException {
        if (CalDavFetcher.hasDoctype(xml)) throw new IOException("Invalid multistatus");
        List<Found> out = new ArrayList<>();
        try {
            XmlPullParser p = Xml.newPullParser();
            p.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true);
            p.setInput(new StringReader(xml));
            String href = null;
            String etag = null;
            String ics = null;
            int event;
            while ((event = p.next()) != XmlPullParser.END_DOCUMENT) {
                if (event == XmlPullParser.START_TAG) {
                    if (DAV.equals(p.getNamespace()) && "response".equals(p.getName())) {
                        href = null;
                        etag = null;
                        ics = null;
                    } else if (DAV.equals(p.getNamespace()) && "href".equals(p.getName())) {
                        href = p.nextText().trim();
                    } else if (DAV.equals(p.getNamespace()) && "getetag".equals(p.getName())) {
                        etag = p.nextText().trim();
                    } else if (CALDAV.equals(p.getNamespace()) && "calendar-data".equals(p.getName())) {
                        ics = p.nextText();
                    }
                } else if (event == XmlPullParser.END_TAG && DAV.equals(p.getNamespace()) && "response".equals(p.getName())) {
                    if (href != null && ics != null && ics.contains("BEGIN:")) out.add(new Found(href, etag, ics));
                }
            }
        } catch (Exception e) {
            throw new IOException("Invalid multistatus");
        }
        return out;
    }

    /** Lines with folding undone. */
    static List<String> unfold(String ics) {
        List<String> out = new ArrayList<>();
        for (String line : ics.replace("\r\n", "\n").split("\n", -1)) {
            if (!out.isEmpty() && (line.startsWith(" ") || line.startsWith("\t"))) {
                out.set(out.size() - 1, out.get(out.size() - 1) + line.substring(1));
            } else {
                out.add(line);
            }
        }
        while (!out.isEmpty() && out.get(out.size() - 1).isEmpty()) out.remove(out.size() - 1);
        return out;
    }

    static String name(String line) {
        int end = line.length();
        int colon = line.indexOf(':');
        int semi = line.indexOf(';');
        if (colon >= 0) end = colon;
        if (semi >= 0 && semi < end) end = semi;
        return line.substring(0, end).trim().toUpperCase(Locale.ROOT);
    }

    static String value(String line) {
        int colon = line.indexOf(':');
        return colon < 0 ? "" : line.substring(colon + 1).trim();
    }

    /** The UID of the task (the VTODO without RECURRENCE-ID) in {@code ics}, or null. */
    static String uidOf(String ics) {
        int[] range = taskRange(unfold(ics));
        if (range == null) return null;
        List<String> lines = unfold(ics);
        for (int i = range[0] + 1; i < range[1]; i++) if (name(lines.get(i)).equals("UID")) return value(lines.get(i));
        return null;
    }

    /** First and last line (BEGIN, END) of the main VTODO, or null. */
    static int[] taskRange(List<String> lines) {
        for (int i = 0; i < lines.size(); i++) {
            if (!lines.get(i).trim().equalsIgnoreCase("BEGIN:VTODO")) continue;
            int depth = 0;
            boolean override = false;
            for (int j = i + 1; j < lines.size(); j++) {
                String l = lines.get(j).trim();
                if (l.toUpperCase(Locale.ROOT).startsWith("BEGIN:")) depth++;
                else if (l.equalsIgnoreCase("END:VTODO") && depth == 0) {
                    if (!override) return new int[] {i, j};
                    i = j;
                    break;
                } else if (l.toUpperCase(Locale.ROOT).startsWith("END:")) depth--;
                else if (depth == 0 && name(l).equals("RECURRENCE-ID")) override = true;
            }
        }
        return null;
    }

    /**
     * Null when the task can be completed here; "already" when it is done or
     * due at another time (moved on); "app" when it repeats.
     */
    static String check(String ics, String uid, long due) {
        List<String> lines = unfold(ics);
        int[] range = taskRange(lines);
        if (range == null) return "already";
        boolean repeats = false;
        Long shownDue = null;
        for (int i = range[0] + 1; i < range[1]; i++) {
            String line = lines.get(i);
            String n = name(line);
            if (n.equals("BEGIN")) break;
            if (n.equals("COMPLETED")) return "already";
            if (n.equals("STATUS")) {
                String v = value(line).toUpperCase(Locale.ROOT);
                if (v.equals("COMPLETED") || v.equals("CANCELLED")) return "already";
            }
            if (n.equals("RRULE") || n.equals("RDATE")) repeats = true;
            if (n.equals("DUE")) {
                IcsMini.Time t = IcsMini.parseTime(dueProp(line));
                if (t != null) shownDue = t.millis;
            }
        }
        if (repeats) return "app";
        if (shownDue != null && shownDue != due) return "already";
        return null;
    }

    /** A DUE line as IcsMini reads it. */
    private static IcsMini.Prop dueProp(String line) {
        List<IcsMini.Component> cals = IcsMini.parse("BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\n" + line + "\r\nEND:VTODO\r\nEND:VCALENDAR\r\n");
        if (cals.isEmpty()) return null;
        List<IcsMini.Component> todos = cals.get(0).all("VTODO");
        return todos.isEmpty() ? null : todos.get(0).prop("DUE");
    }

    private static String utc(long millis) {
        SimpleDateFormat f = new SimpleDateFormat("yyyyMMdd'T'HHmmss'Z'", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(millis));
    }

    /**
     * The text with the task marked completed now: STATUS, COMPLETED,
     * PERCENT-COMPLETE, and its stamps, as the app writes them. Null when
     * there is no task of that UID in it.
     */
    static String markCompleted(String ics, String uid, long now) {
        List<String> lines = unfold(ics);
        int[] range = taskRange(lines);
        if (range == null) return null;
        List<String> out = new ArrayList<>();
        String stamp = utc(now);
        int depth = 0;
        int sequence = -1;
        boolean found = false;
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            boolean inTask = i > range[0] && i < range[1];
            if (inTask) {
                String n = name(line);
                if (n.equals("BEGIN")) depth++;
                else if (n.equals("END")) depth--;
                else if (depth == 0) {
                    if (n.equals("UID") && value(line).equals(uid)) found = true;
                    if (n.equals("SEQUENCE")) {
                        try {
                            sequence = Integer.parseInt(value(line));
                        } catch (NumberFormatException e) {
                            sequence = 0;
                        }
                        continue;
                    }
                    if (n.equals("STATUS") || n.equals("COMPLETED") || n.equals("PERCENT-COMPLETE") || n.equals("LAST-MODIFIED") || n.equals("DTSTAMP")) continue;
                }
            }
            out.add(line);
            if (i == range[0]) {
                out.add("STATUS:COMPLETED");
                out.add("COMPLETED:" + stamp);
                out.add("PERCENT-COMPLETE:100");
                out.add("DTSTAMP:" + stamp);
                out.add("LAST-MODIFIED:" + stamp);
                out.add("SEQUENCE:__SEQ__");
            }
        }
        if (!found) return null;
        StringBuilder sb = new StringBuilder();
        for (String line : out) {
            if (line.equals("SEQUENCE:__SEQ__")) line = "SEQUENCE:" + (sequence + 1 < 1 ? 1 : sequence + 1);
            fold(sb, line);
        }
        return sb.toString();
    }

    /** Appends a line folded at 75 characters (RFC 5545 3.1), never inside a surrogate pair. */
    static void fold(StringBuilder sb, String line) {
        int start = 0;
        int width = 75;
        while (line.length() - start > width) {
            int end = start + width;
            if (Character.isHighSurrogate(line.charAt(end - 1))) end--;
            sb.append(line, start, end).append("\r\n ");
            start = end;
            width = 74;
        }
        sb.append(line.substring(start)).append("\r\n");
    }
}
