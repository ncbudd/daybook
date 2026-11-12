package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class LegacyAlarmsTest {
    @Test
    public void oldNamesAreExactlyTheOnesTheVersion1021BuildUsed() {
        assertEquals("pl.patrykpro.calendar.REMINDER_FIRE", LegacyAlarms.OLD_REMINDER_ACTION);
        assertEquals("pl.patrykpro.calendar.reminders.ReminderReceiver", LegacyAlarms.OLD_REMINDER_RECEIVER);
        assertEquals("pl.patrykpro.calendar.WIDGET_TICK", LegacyAlarms.OLD_TICK_ACTION);
        assertEquals("pl.patrykpro.calendar.reminders.AgendaWidgetProvider", LegacyAlarms.OLD_TICK_RECEIVER);
        assertEquals(0x77, LegacyAlarms.TICK_REQUEST_CODE);
    }

    @Test
    public void alwaysLooksForTheWidgetTick() {
        List<LegacyAlarms.Spec> specs = LegacyAlarms.specs(null, null);
        assertEquals(1, specs.size());
        LegacyAlarms.Spec tick = specs.get(0);
        assertEquals(0x77, tick.requestCode);
        assertEquals("pl.patrykpro.calendar.WIDGET_TICK", tick.action);
        assertNull(tick.data);
    }

    @Test
    public void rebuildsOneReminderAlarmPerIdWithItsDataUri() {
        int id = Reminder.idFor("obj#1|15");
        List<LegacyAlarms.Spec> specs = LegacyAlarms.specs(Collections.singletonList(id), null);
        assertEquals(2, specs.size());
        LegacyAlarms.Spec s = specs.get(1);
        assertEquals(id, s.requestCode);
        assertEquals("pl.patrykpro.calendar.REMINDER_FIRE", s.action);
        assertEquals("calendar://reminder/" + id, s.data);
        assertEquals("pl.patrykpro.calendar.reminders.ReminderReceiver", s.className);
    }

    @Test
    public void storedKeysAndScheduledIdsAreMergedWithoutDuplicates() {
        int a = Reminder.idFor("a|15");
        int b = Reminder.idFor("b|60");
        List<LegacyAlarms.Spec> specs = LegacyAlarms.specs(Arrays.asList(a, 5), Arrays.asList("a|15", "b|60"));
        // tick + a, 5, b
        assertEquals(4, specs.size());
        assertEquals(a, specs.get(1).requestCode);
        assertEquals(5, specs.get(2).requestCode);
        assertEquals(b, specs.get(3).requestCode);
    }

    @Test
    public void snoozeKeysHashLikeTheOldBuildDid() {
        // A snooze is a stored reminder with its own key; same hash function as before.
        String key = "obj#1|15|snooze1700000000000";
        List<LegacyAlarms.Spec> specs = LegacyAlarms.specs(null, Collections.singletonList(key));
        assertEquals(Reminder.idFor(key), specs.get(1).requestCode);
    }
}
