package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

/**
 * Items already in a calendar carry the property names of earlier versions;
 * they are still read (the new name wins when both are there) and never
 * rewritten by the phone.
 */
public class LegacyPropertyTest {
    private static final long DUE = 1791788400000L; // 2026-10-12T07:00:00Z

    private static IcsMini.Component event(String lines) {
        String ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e\r\n" + lines + "END:VEVENT\r\nEND:VCALENDAR\r\n";
        return IcsMini.parse(ics).get(0).all("VEVENT").get(0);
    }

    @Test
    public void readsTheOldNameAndTheNewOne() {
        IcsMini.Component old = event("X-PATRYKPRO-TRAVEL:30\r\nX-PATRYKPRO-HIDDEN:TRUE\r\n");
        assertEquals("30", ReminderSyncWorker.textOf(old, ReminderSyncWorker.TRAVEL, ReminderSyncWorker.LEGACY_TRAVEL));
        assertEquals("TRUE", ReminderSyncWorker.flagText(old, ReminderSyncWorker.HIDDEN, ReminderSyncWorker.LEGACY_HIDDEN));
        IcsMini.Component fresh = event("X-DAYBOOK-TRAVEL:45\r\n");
        assertEquals("45", ReminderSyncWorker.textOf(fresh, ReminderSyncWorker.TRAVEL, ReminderSyncWorker.LEGACY_TRAVEL));
    }

    @Test
    public void theNewNameWinsWhenBothArePresent() {
        IcsMini.Component both = event("X-PATRYKPRO-TRAVEL:30\r\nX-DAYBOOK-TRAVEL:45\r\nX-PATRYKPRO-HIDDEN:TRUE\r\nX-DAYBOOK-HIDDEN:FALSE\r\n");
        assertEquals("45", ReminderSyncWorker.textOf(both, ReminderSyncWorker.TRAVEL, ReminderSyncWorker.LEGACY_TRAVEL));
        assertEquals("FALSE", ReminderSyncWorker.flagText(both, ReminderSyncWorker.HIDDEN, ReminderSyncWorker.LEGACY_HIDDEN));
    }

    @Test
    public void anOldHiddenAndPersistentEventStillWorksInTheSync() {
        String ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:h\r\nSUMMARY:Secret\r\nLOCATION:Somewhere\r\nX-PATRYKPRO-HIDDEN:TRUE\r\n"
            + "X-PATRYKPRO-PERSISTENT:TRUE\r\nDTSTART:20261012T070000Z\r\n"
            + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        List<Reminder> out = new ArrayList<>();
        ReminderSyncWorker.collectEvents("cal", ics, 0, Long.MAX_VALUE, "(none)", "Hidden", out);
        assertFalse(out.isEmpty());
        assertEquals("Hidden", out.get(0).title);
        assertTrue(out.get(0).persistent);
    }

    @Test
    public void markingATaskDoneKeepsAnOldPropertyAsItIs() {
        String task = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Pay rent\r\n"
            + "DUE:20261012T070000Z\r\nSTATUS:NEEDS-ACTION\r\nX-PATRYKPRO-PERSISTENT:TRUE\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        String done = TaskCompleter.markCompleted(task, "t1", DUE + 60000);
        assertNotNull(done);
        assertTrue(done.contains("X-PATRYKPRO-PERSISTENT:TRUE\r\n"));
        assertFalse(done.contains("X-DAYBOOK"));
    }
}
