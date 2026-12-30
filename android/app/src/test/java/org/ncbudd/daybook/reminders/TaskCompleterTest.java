package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Daybook: Done on a task's notification, marked on the server without the app. */
public class TaskCompleterTest {
    private static final long DUE = 1791788400000L; // 2026-10-12T07:00:00Z
    private static final String TASK = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Pay rent\r\n"
        + "DUE:20261012T070000Z\r\nSTATUS:NEEDS-ACTION\r\nSEQUENCE:2\r\nX-DAYBOOK-PERSISTENT:TRUE\r\n"
        + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Pay rent\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";

    @Test
    public void marksAnOpenTaskCompletedAndKeepsTheRest() {
        assertNull(TaskCompleter.check(TASK, "t1", DUE));
        String done = TaskCompleter.markCompleted(TASK, "t1", DUE + 60000);
        assertNotNull(done);
        assertTrue(done.contains("STATUS:COMPLETED\r\n"));
        assertTrue(done.contains("COMPLETED:20261012T070100Z\r\n"));
        assertTrue(done.contains("PERCENT-COMPLETE:100\r\n"));
        assertTrue(done.contains("SEQUENCE:3\r\n"));
        assertFalse(done.contains("NEEDS-ACTION"));
        // The alarm's own lines and the rest stay.
        assertTrue(done.contains("TRIGGER:-PT15M") && done.contains("X-DAYBOOK-PERSISTENT:TRUE") && done.contains("SUMMARY:Pay rent"));
        assertEquals(1, done.split("BEGIN:VTODO", -1).length - 1);
        // Read back: completed.
        assertEquals("already", TaskCompleter.check(done, "t1", DUE));
    }

    @Test
    public void leavesDoneAndMovedTasksAloneAndTellsRepeatingOnes() {
        assertEquals("already", TaskCompleter.check(TASK, "t1", DUE + 86400000L));
        assertEquals("already", TaskCompleter.check(TASK.replace("STATUS:NEEDS-ACTION", "STATUS:CANCELLED"), "t1", DUE));
        String repeating = TASK.replace("SEQUENCE:2", "RRULE:FREQ=MONTHLY");
        assertEquals("repeats", TaskCompleter.check(repeating, "t1", DUE));
        // Moved on to its next date since the notification was shown: a Done does not take that one as well.
        assertEquals("already", TaskCompleter.check(repeating, "t1", DUE - 86400000L));
        // Nothing says which date was done.
        assertEquals("app", TaskCompleter.check(repeating, "t1", Reminder.NO_START));
        assertNull(TaskCompleter.markCompleted(TASK, "other", DUE));
    }

    @Test
    public void readsFoldedLinesAndFoldsLongOnes() {
        String folded = TASK.replace("SUMMARY:Pay rent\r\n", "SUMMARY:Pay rent and\r\n  the water bill " + "x".repeat(90) + "\r\n");
        assertEquals("t1", TaskCompleter.uidOf(folded));
        String done = TaskCompleter.markCompleted(folded, "t1", DUE);
        for (String line : done.split("\r\n")) assertTrue(line.length() <= 75);
        assertTrue(String.join("", TaskCompleter.unfold(done)).contains("Pay rent and the water bill"));
    }

    @Test
    public void readsTheTasksPropertiesAfterAnAlarmToo() {
        String alarm = "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\n";
        String base = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Pay rent\r\n" + alarm;
        String end = "END:VTODO\r\nEND:VCALENDAR\r\n";
        // A repeating task with its rule after the alarm moves on, and is not ended.
        assertEquals("repeats", TaskCompleter.check(base + "DUE:20261012T070000Z\r\nRRULE:FREQ=DAILY\r\n" + end, "t1", DUE));
        assertEquals("already", TaskCompleter.check(base + "DUE:20261012T070000Z\r\nSTATUS:COMPLETED\r\n" + end, "t1", DUE));
        assertEquals("already", TaskCompleter.check(base + "DUE:20261013T070000Z\r\n" + end, "t1", DUE));
        assertNull(TaskCompleter.check(base + "DUE:20261012T070000Z\r\n" + end, "t1", DUE));
        // The alarm's own lines are not the task's.
        assertNull(TaskCompleter.check(TASK.replace("TRIGGER:-PT15M", "TRIGGER:-PT15M\r\nSTATUS:COMPLETED"), "t1", DUE));
    }

    @Test
    public void foldsAtSeventyFiveOctetsNotCharacters() {
        String summary = "SUMMARY:" + "\u0436".repeat(40) + "\uD83D\uDE00".repeat(20) + "x".repeat(10);
        StringBuilder sb = new StringBuilder();
        TaskCompleter.fold(sb, summary);
        String[] lines = sb.toString().split("\r\n");
        assertTrue(lines.length > 2);
        for (String line : lines) {
            assertTrue(line.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= 75);
            // Never a broken character.
            assertFalse(line.isEmpty() || Character.isHighSurrogate(line.charAt(line.length() - 1)));
        }
        assertEquals(summary, TaskCompleter.unfold(sb.toString()).get(0));
        StringBuilder ascii = new StringBuilder();
        TaskCompleter.fold(ascii, "x".repeat(75));
        assertEquals("x".repeat(75) + "\r\n", ascii.toString());
    }

    /** Reading one of these must not hold the phone up: an inline picture, and tasks that never end. */
    @Test(timeout = 5000)
    public void readsHugeAndBrokenTasksInTimeThatGrowsWithTheirSize() {
        String picture = "ATTACH;ENCODING=BASE64;VALUE=BINARY:" + ("A".repeat(74) + "\r\n ").repeat(60_000) + "\r\n";
        String task = TASK.replace("STATUS:", picture + "STATUS:");
        assertNull(TaskCompleter.check(task, "t1", DUE));
        assertEquals("t1", TaskCompleter.uidOf(task));

        assertNull(TaskCompleter.taskRange(TaskCompleter.unfold("BEGIN:VTODO\r\n".repeat(100_000))));
        // Dates changed on their own before the task itself are looked through as before.
        String changed = "BEGIN:VTODO\r\nUID:t1\r\nRECURRENCE-ID:20261012T070000Z\r\nEND:VTODO\r\n".repeat(500);
        assertEquals("t1", TaskCompleter.uidOf(TASK.replace("BEGIN:VTODO", changed + "BEGIN:VTODO")));
    }

    @Test
    public void readsAMultistatusAsAServerWritesIt() throws Exception {
        String xml = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
            + "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:caldav\">"
            + "<D:response><D:href>/dav/calendars/user/anna/work/a%20b&amp;c.ics</D:href><D:propstat><D:prop>"
            + "<D:getetag>\"e&amp;1\"</D:getetag><C:calendar-data><![CDATA[" + TASK + "]]></C:calendar-data>"
            + "</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
            + "<D:response><D:href>/dav/calendars/user/anna/work/gone.ics</D:href><D:propstat><D:prop><D:getetag/></D:prop>"
            + "<D:status>HTTP/1.1 404 Not Found</D:status></D:propstat></D:response>"
            + "</D:multistatus>";
        java.util.List<TaskCompleter.Found> found = TaskCompleter.parse(xml);
        assertEquals(1, found.size());
        assertEquals("/dav/calendars/user/anna/work/a%20b&c.ics", found.get(0).href);
        assertEquals("\"e&1\"", found.get(0).etag);
        assertEquals("t1", TaskCompleter.uidOf(found.get(0).ics));
        // Escaped instead of CDATA, and default namespaces instead of prefixes.
        String plain = "<multistatus xmlns=\"DAV:\"><response><href>/t.ics</href><propstat><prop><getetag>\"2\"</getetag>"
            + "<calendar-data xmlns=\"urn:ietf:params:xml:ns:caldav\">" + TASK.replace("&", "&amp;").replace("<", "&lt;") + "</calendar-data>"
            + "</prop></propstat></response></multistatus>";
        assertEquals("/t.ics", TaskCompleter.parse(plain).get(0).href);
        // XML reads its CR LF line ends as LF, which the task's own reading takes as well.
        assertEquals(TASK.replace("\r\n", "\n"), TaskCompleter.parse(plain).get(0).ics);
        assertNull(TaskCompleter.check(TaskCompleter.parse(plain).get(0).ics, "t1", DUE));
    }

    @Test
    public void tellsPermanentRefusalsFromPassingTrouble() {
        for (int code : new int[] {400, 401, 403, 404, 405, 409, 415}) assertTrue(String.valueOf(code), TaskCompleter.permanent(code));
        for (int code : new int[] {408, 412, 429, 500, 502, 503, 507}) assertFalse(String.valueOf(code), TaskCompleter.permanent(code));
    }

    @Test
    public void escapesTheUidInTheQuery() {
        assertEquals("a&amp;b&lt;", TaskCompleter.escapeXml("a&b<"));
    }

    @Test
    public void aColonInAQuotedParameterIsNotWhereTheValueStarts() {
        assertEquals("20261012T070000", TaskCompleter.value("DUE;TZID=\"Custom:Zone\":20261012T070000"));
        assertEquals("t1", TaskCompleter.value("UID:t1"));
        assertEquals("", TaskCompleter.value("NOVALUE"));
        String odd = TASK.replace("UID:t1", "UID;X-NOTE=\"a:b\":t1");
        assertEquals("t1", TaskCompleter.uidOf(odd));
    }

    @Test
    public void anEmptyEtagInALaterPropstatDoesNotEraseTheRealOne() throws Exception {
        String xml = "<?xml version=\"1.0\"?><d:multistatus xmlns:d=\"DAV:\" xmlns:c=\"urn:ietf:params:xml:ns:caldav\"><d:response><d:href>/a.ics</d:href>"
            + "<d:propstat><d:prop><d:getetag>\"abc\"</d:getetag><c:calendar-data>BEGIN:VCALENDAR\nEND:VCALENDAR</c:calendar-data></d:prop></d:propstat>"
            + "<d:propstat><d:prop><d:getetag/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response></d:multistatus>";
        java.util.List<TaskCompleter.Found> found = TaskCompleter.parse(xml);
        assertEquals(1, found.size());
        assertEquals("\"abc\"", found.get(0).etag);
    }

    @Test
    public void alarmUidBeforeTaskUidDoesNotShadowTheTasksUid() {
        String ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\n"
            + "BEGIN:VALARM\r\nUID:alarm-uid-1\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\n"
            + "UID:task-uid-1\r\nSUMMARY:Pay rent\r\nDUE:20261012T070000Z\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        assertEquals("task-uid-1", TaskCompleter.uidOf(ics));
    }

    @Test
    public void noStartDueAllowsCompletingATaskWithADueDate() {
        assertNull(TaskCompleter.check(TASK, "t1", Reminder.NO_START));
    }

    @Test
    public void unresolvedTimezoneHandsOffToAppInsteadOfFalselyReturningAlready() {
        String windowsTz = TASK.replace("DUE:20261012T070000Z", "DUE;TZID=Eastern Standard Time:20261012T070000");
        assertEquals("app", TaskCompleter.check(windowsTz, "t1", DUE));
        // Already completed tasks still report "already" even with an unresolved zone.
        assertEquals("already", TaskCompleter.check(windowsTz.replace("STATUS:NEEDS-ACTION", "STATUS:COMPLETED"), "t1", DUE));
    }
}
