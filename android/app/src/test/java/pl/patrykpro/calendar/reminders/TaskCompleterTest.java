package pl.patrykpro.calendar.reminders;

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
        + "DUE:20261012T070000Z\r\nSTATUS:NEEDS-ACTION\r\nSEQUENCE:2\r\nX-PATRYKPRO-PERSISTENT:TRUE\r\n"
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
        assertTrue(done.contains("TRIGGER:-PT15M") && done.contains("X-PATRYKPRO-PERSISTENT:TRUE") && done.contains("SUMMARY:Pay rent"));
        assertEquals(1, done.split("BEGIN:VTODO", -1).length - 1);
        // Read back: completed.
        assertEquals("already", TaskCompleter.check(done, "t1", DUE));
    }

    @Test
    public void leavesDoneMovedAndRepeatingTasksAlone() {
        assertEquals("already", TaskCompleter.check(TASK, "t1", DUE + 86400000L));
        assertEquals("already", TaskCompleter.check(TASK.replace("STATUS:NEEDS-ACTION", "STATUS:CANCELLED"), "t1", DUE));
        assertEquals("app", TaskCompleter.check(TASK.replace("SEQUENCE:2", "RRULE:FREQ=MONTHLY"), "t1", DUE));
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
    public void escapesTheUidInTheQuery() {
        assertEquals("a&amp;b&lt;", TaskCompleter.escapeXml("a&b<"));
    }
}
