package org.ncbudd.daybook.reminders;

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
import java.util.UUID;

import okhttp3.Credentials;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.ncbudd.daybook.util.NoCredentials;

/**
 * Daybook: Done on a task's notification, without opening the app: the task is
 * marked completed on the CalDAV server directly (TaskDoneWorker). A repeating
 * one moves on to its next date instead ({@link TaskRepeat}), and the date done
 * stays behind as a completed task of its own, as when it is ticked in the app.
 * Only a rule the phone does not know is left to the app ({@link Outcome#NEEDS_APP}).
 */
final class TaskCompleter {
    private static final String DAV = "DAV:";
    private static final String CALDAV = "urn:ietf:params:xml:ns:caldav";
    private static final MediaType XML = MediaType.parse("application/xml; charset=utf-8");
    private static final MediaType ICS = MediaType.parse("text/calendar; charset=utf-8");
    private static final long MAX_BODY = 2L * 1024 * 1024;

    enum Outcome {
        /** Marked completed on the server, or moved on to its next date. */
        DONE,
        /** Nothing to do: the task is gone, done already, or moved on to another date. */
        ALREADY,
        /** A task this cannot change (a rule or a zone the phone does not know): the app does it when it next runs. */
        NEEDS_APP
    }

    /**
     * Daybook: the server refuses for good (signed out, no such calendar, not
     * allowed): trying again later changes nothing, so the worker hands the
     * Done to the app at once.
     */
    static final class PermanentException extends IOException {
        PermanentException(String message) {
            super(message);
        }
    }

    /** Answers that trying again does not change. */
    static boolean permanent(int code) {
        return code == 400 || code == 401 || code == 403 || code == 404 || code == 405 || code == 409 || code == 415;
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
     * Marks the task {@code uid} completed, or moves it on to its next date
     * when it repeats, when it is still open and due at {@code due}. Throws
     * when the server cannot be reached or refuses (the worker tries again
     * later).
     */
    Outcome complete(String calendarUrl, String uid, long due, long now) throws IOException {
        HttpUrl base = NoCredentials.parse(calendarUrl);
        if (base == null) throw new IOException("Invalid calendar address");
        freshConnection();
        // The record of the date done, while the task itself has yet to move on.
        HttpUrl record = null;
        for (int attempt = 0; attempt < 2; attempt++) {
            Found found = find(base, uid);
            String state = found == null ? "already" : check(found.ics, uid, due);
            if ("already".equals(state)) return leave(record, Outcome.ALREADY);
            if ("app".equals(state)) return leave(record, Outcome.NEEDS_APP);
            HttpUrl target = base.resolve(found.href);
            if (target == null || !CalDavFetcher.sameOrigin(base, target)) throw new IOException("Task on another server");
            String changed = null;
            if ("repeats".equals(state)) {
                TaskRepeat.Step step = TaskRepeat.next(found.ics, now);
                if (step == null) return leave(record, Outcome.NEEDS_APP);
                changed = step.ics;
                // Before the task moves on: a try that ends in between is made up for by the next one,
                // which finds the task still due and the record there already.
                if (changed != null && record == null) record = putRecord(base, found.ics, uid, now);
            }
            // No date left, or none but this one.
            if (changed == null) changed = markCompleted(found.ics, uid, now);
            if (changed == null) return leave(record, Outcome.NEEDS_APP);
            int code = put(target, changed, found.etag, false);
            if (code >= 200 && code < 300) return Outcome.DONE;
            // Changed in between (another device), or gone: read it again once.
            if (code == 412 || (code == 404 && attempt == 0)) continue;
            if (permanent(code)) {
                leave(record, Outcome.NEEDS_APP);
                throw new PermanentException("HTTP " + code);
            }
            throw new IOException("HTTP " + code);
        }
        throw new IOException("The task kept changing");
    }

    /**
     * The date done of a repeating task, as a completed task of its own (as
     * completedCopy in src/lib/ical/tasks.ts). Its UID follows from the task
     * and the date, so a second try finds the first one's instead of adding
     * another. Returns its address when it was written now, else null: a server
     * that refuses it does not keep the task from moving on.
     */
    private HttpUrl putRecord(HttpUrl base, String ics, String uid, long now) throws IOException {
        String recordUid = recordUid(base, ics, uid);
        String text = TaskRepeat.record(ics, recordUid, now);
        if (text == null) return null;
        HttpUrl target = base.newBuilder().addPathSegment(recordUid + ".ics").build();
        int code = put(target, text, null, true);
        if (code >= 200 && code < 300) return target;
        if (code == 412 || permanent(code)) return null;
        throw new IOException("HTTP " + code);
    }

    static String recordUid(HttpUrl calendar, String ics, String uid) {
        List<String> lines = unfold(ics);
        int[] range = taskRange(lines);
        String due = "";
        int depth = 0;
        if (range != null) {
            for (int i = range[0] + 1; i < range[1]; i++) {
                String n = name(lines.get(i));
                if (n.equals("BEGIN")) depth++;
                else if (n.equals("END")) depth--;
                else if (depth == 0 && n.equals("DUE")) due = value(lines.get(i));
            }
        }
        return UUID.nameUUIDFromBytes((calendar.encodedPath() + "|" + uid + "|" + due).getBytes(StandardCharsets.UTF_8)).toString();
    }

    /** The task was not moved on here after all: whoever did it, or will, keeps the record, so the one written now goes again. */
    private Outcome leave(HttpUrl record, Outcome outcome) {
        if (record == null) return outcome;
        freshConnection();
        try (Response res = client.newCall(new Request.Builder().url(record).header("Authorization", auth).delete().build()).execute()) {
            return outcome;
        } catch (IOException e) {
            // One completed task too many, at worst.
            return outcome;
        }
    }

    /**
     * Simple servers (Radicale's built-in one) close the connection after each
     * answer without saying so. A write is never sent twice (TaskDoneWorker), so
     * it must not start on such a one, as in DavHttpClient: idle ones go first.
     */
    private void freshConnection() {
        client.connectionPool().evictAll();
    }

    /**
     * PUTs the changed task to {@code target}, or a new one ({@code create})
     * where there is none yet, following up to three redirects within the
     * same server (the method and body are sent again); returns the final
     * status.
     */
    private int put(HttpUrl target, String ics, String etag, boolean create) throws IOException {
        for (int hop = 0; hop < 4; hop++) {
            Request.Builder put = new Request.Builder()
                .url(target)
                .header("Authorization", auth)
                .put(RequestBody.create(ics.getBytes(StandardCharsets.UTF_8), ICS));
            if (create) put.header("If-None-Match", "*");
            else if (etag != null && !etag.isEmpty()) put.header("If-Match", etag);
            freshConnection();
            try (Response res = client.newCall(put.build()).execute()) {
                int code = res.code();
                String location = res.header("Location");
                if ((code == 301 || code == 302 || code == 307 || code == 308) && location != null) {
                    HttpUrl next = target.resolve(location);
                    // The request carries the password: never to another server.
                    if (next == null || !CalDavFetcher.sameOrigin(target, next)) throw new IOException("Redirect to another server refused");
                    target = next;
                    continue;
                }
                return code;
            }
        }
        throw new IOException("Too many redirects");
    }

    private Found find(HttpUrl base, String uid) throws IOException {
        String body = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
            + "<c:calendar-query xmlns:d=\"DAV:\" xmlns:c=\"" + CALDAV + "\"><d:prop><d:getetag/><c:calendar-data/></d:prop>"
            + "<c:filter><c:comp-filter name=\"VCALENDAR\"><c:comp-filter name=\"VTODO\">"
            + "<c:prop-filter name=\"UID\"><c:text-match collation=\"i;octet\">" + escapeXml(uid) + "</c:text-match></c:prop-filter>"
            + "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>";
        String text;
        try {
            // Daybook: redirects followed as the background refresh does (CalDavFetcher).
            text = CalDavFetcher.report(client, auth, base, body, MAX_BODY);
        } catch (CalDavFetcher.HttpStatusException e) {
            if (permanent(e.code)) throw new PermanentException(e.getMessage());
            throw e;
        }
        List<Found> all = parse(text);
        for (Found f : all) if (uid.equals(uidOf(f.ics))) return f;
        return null;
    }

    static String escapeXml(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    /** The responses of a multistatus: href, etag and calendar data of each. */
    static List<Found> parse(String xml) throws IOException {
        if (CalDavFetcher.hasDoctype(xml)) throw new IOException("Invalid multistatus");
        List<Found> out = new ArrayList<>();
        try {
            XmlPullParser p = XmlParsers.newParser();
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
                        // A second, empty answer (another propstat) does not erase the etag.
                        String found = p.nextText().trim();
                        if (!found.isEmpty()) etag = found;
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
        // One buffer per logical line: an inline attachment is folded into tens of thousands of them.
        StringBuilder logical = null;
        for (String line : ics.replace("\r\n", "\n").split("\n", -1)) {
            if (logical != null && (line.startsWith(" ") || line.startsWith("\t"))) {
                logical.append(line, 1, line.length());
            } else {
                if (logical != null) out.add(logical.toString());
                logical = new StringBuilder(line);
            }
        }
        if (logical != null) out.add(logical.toString());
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
        // The first colon outside a quoted parameter value ends the name and parameters.
        boolean quoted = false;
        for (int i = 0; i < line.length(); i++) {
            char c = line.charAt(i);
            if (c == '"') quoted = !quoted;
            else if (c == ':' && !quoted) return line.substring(i + 1).trim();
        }
        return "";
    }

    /** The UID of the task (the VTODO without RECURRENCE-ID) in {@code ics}, or null. */
    static String uidOf(String ics) {
        List<String> lines = unfold(ics);
        int[] range = taskRange(lines);
        if (range == null) return null;
        int depth = 0;
        for (int i = range[0] + 1; i < range[1]; i++) {
            String line = lines.get(i);
            String n = name(line);
            if (n.equals("BEGIN")) depth++;
            else if (n.equals("END")) depth--;
            else if (depth == 0 && n.equals("UID")) return value(line);
        }
        return null;
    }

    /** First and last line (BEGIN, END) of the main VTODO, or null. */
    static int[] taskRange(List<String> lines) {
        // Every task is looked through once; a file of tasks that never end would be so from each of them.
        long left = 4L * lines.size() + 1000;
        for (int i = 0; i < lines.size(); i++) {
            if (!lines.get(i).trim().equalsIgnoreCase("BEGIN:VTODO")) continue;
            int depth = 0;
            boolean override = false;
            for (int j = i + 1; j < lines.size(); j++) {
                if (--left < 0) return null;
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
     * Null when the task can be completed as it is; "repeats" when it moves on
     * to its next date instead; "already" when it is done or due at another
     * time (moved on); "app" when its due zone cannot be resolved here, or it
     * repeats and nothing says which of its dates was done.
     */
    static String check(String ics, String uid, long due) {
        List<String> lines = unfold(ics);
        int[] range = taskRange(lines);
        if (range == null) return "already";
        boolean repeats = false;
        boolean unresolvedZone = false;
        Long shownDue = null;
        int depth = 0;
        for (int i = range[0] + 1; i < range[1]; i++) {
            String line = lines.get(i);
            String n = name(line);
            // Daybook: the task's own properties, also those after an alarm (any order is allowed).
            if (n.equals("BEGIN")) {
                depth++;
                continue;
            }
            if (n.equals("END")) {
                depth--;
                continue;
            }
            if (depth > 0) continue;
            if (n.equals("COMPLETED")) return "already";
            if (n.equals("STATUS")) {
                String v = value(line).toUpperCase(Locale.ROOT);
                if (v.equals("COMPLETED") || v.equals("CANCELLED")) return "already";
            }
            if (n.equals("RRULE") || n.equals("RDATE")) repeats = true;
            if (n.equals("DUE")) {
                IcsMini.Time t = IcsMini.parseTime(dueProp(line));
                if (t != null) {
                    if (t.unresolvedZone) unresolvedZone = true;
                    shownDue = t.millis;
                }
            }
        }
        if (unresolvedZone || (repeats && (due == Reminder.NO_START || shownDue == null))) return "app";
        if (due != Reminder.NO_START && shownDue != null && shownDue != due) return "already";
        return repeats ? "repeats" : null;
    }

    /** A DUE line as IcsMini reads it. */
    private static IcsMini.Prop dueProp(String line) {
        List<IcsMini.Component> cals = IcsMini.parse("BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\n" + line + "\r\nEND:VTODO\r\nEND:VCALENDAR\r\n");
        if (cals.isEmpty()) return null;
        List<IcsMini.Component> todos = cals.get(0).all("VTODO");
        return todos.isEmpty() ? null : todos.get(0).prop("DUE");
    }

    static String utc(long millis) {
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

    /**
     * Appends a line folded at 75 octets of UTF-8 (RFC 5545 3.1; the
     * continuation's leading space counts), never inside a character.
     */
    static void fold(StringBuilder sb, String line) {
        int start = 0;
        int width = 75;
        int bytes = 0;
        int i = 0;
        while (i < line.length()) {
            int cp = line.codePointAt(i);
            int len = utf8Length(cp);
            if (bytes + len > width && i > start) {
                sb.append(line, start, i).append("\r\n ");
                start = i;
                bytes = 0;
                width = 74;
                continue;
            }
            bytes += len;
            i += Character.charCount(cp);
        }
        sb.append(line.substring(start)).append("\r\n");
    }

    private static int utf8Length(int codePoint) {
        if (codePoint < 0x80) return 1;
        if (codePoint < 0x800) return 2;
        if (codePoint < 0x10000) return 3;
        return 4;
    }
}
