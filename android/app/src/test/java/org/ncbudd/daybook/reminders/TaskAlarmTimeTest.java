package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.TimeZone;

/** Daybook: a task's reminders follow its due time's zone, and a day-long alarm offset counts calendar days. */
public class TaskAlarmTimeTest {
    private static final TimeZone NEW_YORK = TimeZone.getTimeZone("America/New_York");
    private TimeZone before;

    @Before
    public void fixZone() {
        before = TimeZone.getDefault();
        TimeZone.setDefault(NEW_YORK);
    }

    @After
    public void restoreZone() {
        TimeZone.setDefault(before);
    }

    private static long at(int month, int day, int hour) {
        Calendar c = Calendar.getInstance(NEW_YORK);
        c.clear();
        c.set(2026, month - 1, day, hour, 0, 0);
        return c.getTimeInMillis();
    }

    @Test
    public void aDayBeforeAcrossTheSpringForwardIsTheSameWallClockTime() {
        // Mar 8 2026 is the spring-forward day in New York: 24 hours before Mar 9 09:00 would be Mar 8 10:00.
        IcsMini.Component alarm = IcsMini.parse("BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P1D\r\nEND:VALARM\r\n").get(0);
        long start = at(3, 9, 9);
        assertEquals(Long.valueOf(at(3, 8, 9)), ReminderSyncWorker.triggerTime(alarm, start, start));
        IcsMini.Component week = IcsMini.parse("BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P1W\r\nEND:VALARM\r\n").get(0);
        assertEquals(Long.valueOf(at(3, 2, 9)), ReminderSyncWorker.triggerTime(week, start, start));
        // The part of a day stays exact.
        IcsMini.Component mixed = IcsMini.parse("BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P1DT2H\r\nEND:VALARM\r\n").get(0);
        assertEquals(Long.valueOf(at(3, 8, 9) - 2 * 3600000L), ReminderSyncWorker.triggerTime(mixed, start, start));
        // Short offsets are unchanged.
        IcsMini.Component minutes = IcsMini.parse("BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\n").get(0);
        assertEquals(Long.valueOf(start - 900000L), ReminderSyncWorker.triggerTime(minutes, start, start));
    }

    @Test
    public void aTaskIsFloatingByItsDueTimeNotByItsStart() {
        String ics = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:t\r\nSUMMARY:Pay\r\nDTSTART;TZID=Europe/Berlin:20261012T080000\r\nDUE:20261012T090000Z\r\n"
            + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        List<Reminder> out = new ArrayList<>();
        ReminderSyncWorker.collectTasks("cal", ics, 0, Long.MAX_VALUE, "", out);
        assertEquals(1, out.size());
        assertFalse(out.get(0).floating);

        String floatingDue = ics.replace("DUE:20261012T090000Z", "DUE:20261012T090000");
        out.clear();
        ReminderSyncWorker.collectTasks("cal", floatingDue, 0, Long.MAX_VALUE, "", out);
        assertEquals(1, out.size());
        assertTrue(out.get(0).floating);
    }
}
