package pl.patrykpro.calendar.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Daybook: what a Done tap marks done does not depend on reading the vault (AND-2). */
public class DoneRequestTest {
    private static StandingStore.Record record(boolean task) {
        Reminder r = new Reminder("cal|rec|5000|-600", 4400, "Pay rent", "", true, 5000, false, true, task, "rec", "cal");
        return new StandingStore.Record(r, 1, "nonce", "Europe/Warsaw");
    }

    @Test
    public void theNotificationsOwnExtrasComeFirst() {
        DoneRequest d = DoneRequest.of("cal2", "uid", 7000, false, "UTC", record(true));
        assertEquals("cal2", d.calendar);
        assertEquals("uid", d.uid);
        assertEquals(7000, d.due);
        assertFalse(d.floating);
        // Without a record (the vault could not be read) the extras are enough.
        DoneRequest alone = DoneRequest.of("cal2", "uid", 7000, true, "UTC", null);
        assertEquals("uid", alone.uid);
        assertTrue(alone.floating);
        assertEquals("UTC", alone.zone);
    }

    @Test
    public void aNotificationOfAnEarlierVersionUsesItsRecord() {
        DoneRequest d = DoneRequest.of(null, null, Reminder.NO_START, false, null, record(true));
        assertEquals("cal", d.calendar);
        assertEquals("rec", d.uid);
        assertEquals(5000, d.due);
        assertTrue(d.floating);
        assertEquals("Europe/Warsaw", d.zone);
    }

    @Test
    public void withNeitherThereIsNothingToDoAndTheNotificationStays() {
        assertNull(DoneRequest.of(null, null, Reminder.NO_START, false, null, null));
        assertNull(DoneRequest.of("", "", 1, false, null, null));
        // An event's record has no Done.
        assertNull(DoneRequest.of(null, null, Reminder.NO_START, false, null, record(false)));
    }

    @Test
    public void oneJobPerTaskAndDueTime() {
        assertEquals(DoneRequest.of("c", "u", 1, false, "", null).workName(), DoneRequest.of("c", "u", 1, true, "UTC", null).workName());
        assertNotEquals(DoneRequest.of("c", "u", 1, false, "", null).workName(), DoneRequest.of("c", "u", 2, false, "", null).workName());
    }
}
