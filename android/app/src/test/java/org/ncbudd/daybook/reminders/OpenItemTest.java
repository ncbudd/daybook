package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class OpenItemTest {
    private static Reminder reminder(long start, String uid, String calendar) {
        return new Reminder("k|1|15", 1, "Dentist", "", false, start, false, false, false, uid, calendar);
    }

    @Test
    public void aReminderOfAnItemNamesIt() {
        assertTrue(OpenItem.named(reminder(1000, "u1", "a|home")));
        // A snoozed copy still leads to its event.
        assertTrue(OpenItem.named(reminder(1000, "u1", "a|home").snoozed("k|1|15|snooze5", 5)));
    }

    @Test
    public void aTestOrAnOldOneOnlyOpensTheApp() {
        assertFalse(OpenItem.named(new Reminder("test|1", 1, "Test", "It works")));
        assertFalse(OpenItem.named(reminder(1000, "", "a|home")));
        assertFalse(OpenItem.named(reminder(1000, "u1", "")));
        assertFalse(OpenItem.named(reminder(Reminder.NO_START, "u1", "a|home")));
    }

    @Test
    public void validatesCalendarUidAndStartSizesAndEmptiness() {
        assertTrue(OpenItem.named("a|home", "u1", 1000L));
        assertTrue(OpenItem.named("a|home", "u1", 0L));
        assertFalse(OpenItem.named(null));
        assertFalse(OpenItem.named(null, "u1", 1000L));
        assertFalse(OpenItem.named("", "u1", 1000L));
        assertFalse(OpenItem.named("a|home", null, 1000L));
        assertFalse(OpenItem.named("a|home", "", 1000L));
        assertFalse(OpenItem.named("a|home", "u1", Reminder.NO_START));
        String max = "x".repeat(Reminder.MAX_KEY);
        String over = max + "x";
        assertTrue(OpenItem.named(max, max, 1000L));
        assertFalse(OpenItem.named(over, "u1", 1000L));
        assertFalse(OpenItem.named("a|home", over, 1000L));
    }
}
