package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.TimeZone;
import java.util.regex.Pattern;

/** Daybook: the next date of a repeating task done on a notification, as the app works it out. */
public class TaskRepeatTest {
    private static final Pattern DATES = Pattern.compile("(DUE|DTSTART|RRULE|EXDATE|X-DAYBOOK-(MOVED-TO|RULE-DUE|RULE-DTSTART))[;:].*");
    private static final long NOW = Instant.parse("2026-12-30T15:00:00Z").toEpochMilli();
    private final TimeZone zone = TimeZone.getDefault();

    @After
    public void restoreZone() {
        TimeZone.setDefault(zone);
    }

    private static String file(List<String> task) {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Water the plants\r\n" + String.join("\r\n", task) + "\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
    }

    private static List<String> strings(JSONArray arr) throws JSONException {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) out.add(arr.getString(i));
        return out;
    }

    /** The dates and the rule, in an order of their own: neither the lines' nor a rule's parts' says anything. */
    private static List<String> dates(List<String> lines) {
        List<String> out = new ArrayList<>();
        for (String line : lines) {
            if (!DATES.matcher(line).matches()) continue;
            if (line.startsWith("RRULE:")) {
                String[] parts = line.substring(6).split(";");
                Arrays.sort(parts);
                line = "RRULE:" + String.join(";", parts);
            }
            out.add(line);
        }
        Collections.sort(out);
        return out;
    }

    /** What differs from the app for one case of the shared file; null when nothing does. */
    static String compare(JSONObject c) throws JSONException {
        TimeZone.setDefault(TimeZone.getTimeZone(c.getString("tz")));
        TaskRepeat.Step step = TaskRepeat.next(file(strings(c.getJSONArray("task"))), Instant.parse(c.getString("now")).toEpochMilli());
        if (step == null) return c.optBoolean("app") ? null : c.getString("name") + ": left to the app";
        if (c.optBoolean("app")) return c.getString("name") + ": not left to the app";
        List<String> expected = c.has("next") ? dates(strings(c.getJSONArray("next"))) : null;
        List<String> actual = step.ics == null ? null : dates(TaskCompleter.unfold(step.ics));
        return expected == null ? (actual == null ? null : c.getString("name") + ": went on to " + actual)
            : expected.equals(actual) ? null : c.getString("name") + ": expected " + expected + ", was " + actual;
    }

    @Test
    public void goesOnAsTheAppDoes() throws Exception {
        String text;
        try (InputStream in = getClass().getResourceAsStream("/repeating-done.json")) {
            assertNotNull(in);
            java.io.ByteArrayOutputStream all = new java.io.ByteArrayOutputStream();
            byte[] part = new byte[8192];
            for (int n = in.read(part); n > 0; n = in.read(part)) all.write(part, 0, n);
            text = all.toString("UTF-8");
        }
        JSONArray cases = new JSONArray(text);
        assertTrue(cases.length() > 40);
        List<String> wrong = new ArrayList<>();
        for (int i = 0; i < cases.length(); i++) {
            String difference = compare(cases.getJSONObject(i));
            if (difference != null) wrong.add(difference);
        }
        assertEquals(Collections.emptyList(), wrong);
    }

    private static final String ZONE = "BEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nBEGIN:STANDARD\r\nDTSTART:20071104T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\n"
        + "TZOFFSETFROM:-0400\r\nTZOFFSETTO:-0500\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n";
    private static final String FULL = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Other//EN\r\n" + ZONE + "BEGIN:VTODO\r\nUID:t1\r\nDTSTAMP:20261201T000000Z\r\n"
        + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nSUMMARY:not the task's\r\nDESCRIPTION:not the task's\r\nTRIGGER;RELATED=END:-PT15M\r\nEND:VALARM\r\n"
        + "SUMMARY:Change the filter\\, the big one in the cupboard under the stairs besi\r\n de the door\r\nDESCRIPTION:Size 4\r\nDUE;TZID=America/New_York:20261230T080000\r\n"
        + "RRULE:FREQ=DAILY;INTERVAL=10\r\nCATEGORIES:Home,Health\r\nCATEGORIES:Small\r\nPRIORITY:5\r\nSTATUS:IN-PROCESS\r\nPERCENT-COMPLETE:40\r\nSEQUENCE:7\r\n"
        + "RELATED-TO:parent\r\nRELATED-TO;RELTYPE=SIBLING:other\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

    @Test
    public void onlyTheDateAndTheStateChange() {
        String next = TaskRepeat.next(FULL, NOW).ics;
        List<String> lines = TaskCompleter.unfold(next);
        assertTrue(lines.containsAll(Arrays.asList("DUE;TZID=America/New_York:20270109T080000", "STATUS:NEEDS-ACTION", "SEQUENCE:8", "DTSTAMP:20261230T150000Z", "LAST-MODIFIED:20261230T150000Z",
            "RRULE:FREQ=DAILY;INTERVAL=10", "X-DAYBOOK-PERSISTENT:TRUE", "TRIGGER;RELATED=END:-PT15M", "PRIORITY:5", "RELATED-TO;RELTYPE=SIBLING:other")));
        assertTrue(next.contains(ZONE));
        assertFalse(next.contains("PERCENT-COMPLETE") || next.contains("IN-PROCESS") || next.contains("20261230T080000") || next.contains("20261201T000000Z"));
        assertEquals(1, Collections.frequency(lines, "DUE;TZID=America/New_York:20270109T080000"));
        // Open, and due on the new date: a second Done of the old one finds nothing to do.
        assertEquals("already", TaskCompleter.check(next, "t1", Instant.parse("2026-12-30T13:00:00Z").toEpochMilli()));
        assertEquals("repeats", TaskCompleter.check(next, "t1", Instant.parse("2027-01-09T13:00:00Z").toEpochMilli()));
        for (String line : next.split("\r\n")) assertTrue(line.getBytes(StandardCharsets.UTF_8).length <= 75);
    }

    @Test
    public void theDateDoneIsACompletedTaskOfItsOwn() {
        String record = TaskRepeat.record(FULL, "new-uid", NOW);
        List<String> lines = TaskCompleter.unfold(record);
        assertEquals("new-uid", TaskCompleter.uidOf(record));
        assertTrue(lines.containsAll(Arrays.asList("SUMMARY:Change the filter\\, the big one in the cupboard under the stairs beside the door", "DESCRIPTION:Size 4",
            "DUE;TZID=America/New_York:20261230T080000", "CATEGORIES:Home,Health", "CATEGORIES:Small", "PRIORITY:5", "RELATED-TO:parent",
            "STATUS:COMPLETED", "COMPLETED:20261230T150000Z", "PERCENT-COMPLETE:100", "SEQUENCE:0")));
        assertTrue(record.contains(ZONE));
        assertFalse(record.contains("VALARM") || record.contains("not the task's") || record.contains("INTERVAL=10") || record.contains("PERSISTENT") || record.contains("SIBLING") || record.contains("UID:t1"));
        assertEquals("already", TaskCompleter.check(record, "new-uid", Instant.parse("2026-12-30T13:00:00Z").toEpochMilli()));
        assertNull(TaskRepeat.record("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n", "x", NOW));
    }

    @Test
    public void aReminderCountedFromTheStartStaysOrIsLeftToTheApp() {
        TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"));
        String alarm = "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM";
        // Without a start, or as long before the due date as ever.
        assertNotNull(TaskRepeat.next(file(Arrays.asList("DUE:20261230T080000", "RRULE:FREQ=WEEKLY", alarm)), NOW));
        assertNotNull(TaskRepeat.next(file(Arrays.asList("DTSTART:20261229T080000", "DUE:20261230T080000", "RRULE:FREQ=WEEKLY", alarm)), NOW));
        // The clocks change between the next start and due date.
        assertNull(TaskRepeat.next(file(Arrays.asList("DTSTART:20270306T080000", "DUE:20270307T080000", "RRULE:FREQ=WEEKLY", alarm)), Instant.parse("2027-03-07T15:00:00Z").toEpochMilli()));
        assertNotNull(TaskRepeat.next(file(Arrays.asList("DTSTART:20270306T080000", "DUE:20270307T080000", "RRULE:FREQ=WEEKLY")), Instant.parse("2027-03-07T15:00:00Z").toEpochMilli()));
    }

    @Test(timeout = 5000)
    public void whatItCannotReadIsLeftToTheApp() {
        for (String rule : new String[] {"", "FREQ=SOMETIMES", "FREQ=DAILY;INTERVAL=0", "FREQ=DAILY;COUNT=x", "FREQ=WEEKLY;BYDAY=2MO", "FREQ=DAILY;FREQ=WEEKLY", "FREQ=YEARLY;BYDAY=MO", "FREQ=MONTHLY;BYMONTHDAY=32",
            // Never comes, or took too long.
            "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=WEEKLY;UNTIL=tomorrow"}) {
            assertNull(rule, TaskRepeat.next(file(Arrays.asList("DUE;VALUE=DATE:20261230", "RRULE:" + rule)), NOW));
        }
        assertNull(TaskRepeat.next(file(Arrays.asList("DUE;TZID=Somewhere:20261230T080000", "RRULE:FREQ=DAILY")), NOW));
        assertNull(TaskRepeat.next(file(Arrays.asList("DTSTART;VALUE=DATE:20261230", "RRULE:FREQ=DAILY")), NOW));
        assertNull(TaskRepeat.next(file(Arrays.asList("DUE;VALUE=DATE:20261230", "RRULE:FREQ=DAILY", "RRULE:FREQ=WEEKLY")), NOW));
        assertNull(TaskRepeat.next("", NOW));
        // 2:30 on the night the clocks go forward: apps differ on when that is.
        assertNull(TaskRepeat.next(file(Arrays.asList("DUE;TZID=America/New_York:20270313T023000", "RRULE:FREQ=DAILY")), Instant.parse("2027-03-13T15:00:00Z").toEpochMilli()));
    }
}
