package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.GregorianCalendar;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

/**
 * Daybook: the phone calendar's doubled calendars (AND-8), the widget's
 * midnight (AND-9) and the downloaded update left in the cache (AND-14).
 */
public class HousekeepingTest {
    private static final TimeZone BERLIN = TimeZone.getTimeZone("Europe/Berlin");

    @Test
    public void keepsTheFirstCalendarOfEachKeyAndRemovesTheDoubles() {
        List<Long> extra = new ArrayList<>();
        Map<String, Long> kept = PhoneCalendarMirror.dedupeCalendars(Arrays.asList("work", "home", "work", "work"), Arrays.asList(3L, 5L, 7L, 9L), extra);
        assertEquals(Long.valueOf(3), kept.get("work"));
        assertEquals(Long.valueOf(5), kept.get("home"));
        assertEquals(2, kept.size());
        assertEquals(Arrays.asList(7L, 9L), extra);
    }

    private static long at(TimeZone zone, int year, int month, int day, int hour, int minute) {
        Calendar c = new GregorianCalendar(zone, Locale.ROOT);
        c.clear();
        c.set(year, month - 1, day, hour, minute, 0);
        return c.getTimeInMillis();
    }

    @Test
    public void theWidgetIsRedrawnAtTheNextLocalMidnight() {
        assertEquals(at(BERLIN, 2026, 11, 10, 0, 0), WidgetTicker.nextLocalMidnight(at(BERLIN, 2026, 11, 9, 23, 59), BERLIN));
        assertEquals(at(BERLIN, 2026, 11, 11, 0, 0), WidgetTicker.nextLocalMidnight(at(BERLIN, 2026, 11, 10, 0, 0), BERLIN));
        // Days of 23 and 25 hours (Berlin's clock changes, 2027-03-28 and 2026-10-25).
        long march = WidgetTicker.nextLocalMidnight(at(BERLIN, 2027, 3, 28, 0, 30), BERLIN);
        assertEquals(at(BERLIN, 2027, 3, 29, 0, 0), march);
        assertEquals(23 * 3600_000L, march - at(BERLIN, 2027, 3, 28, 0, 0));
        long october = WidgetTicker.nextLocalMidnight(at(BERLIN, 2026, 10, 25, 12, 0), BERLIN);
        assertEquals(25 * 3600_000L, october - at(BERLIN, 2026, 10, 25, 0, 0));
    }

    @Test
    public void nextRedrawPicksEarliestTimedEventEndingTodayOrMidnight() {
        TimeZone before = TimeZone.getDefault();
        TimeZone.setDefault(BERLIN);
        try {
            long now = at(BERLIN, 2026, 11, 9, 10, 0);
            long midnight = at(BERLIN, 2026, 11, 10, 0, 0);

            // Empty or null list falls back to midnight.
            assertEquals(midnight, WidgetTicker.nextRedraw(now, BERLIN, Collections.emptyList()));
            assertEquals(midnight, WidgetTicker.nextRedraw(now, BERLIN, null));

            // Event already ended (before or at now) is ignored.
            AgendaStore.Item endedBefore = new AgendaStore.Item("Early", at(BERLIN, 2026, 11, 9, 8, 0), at(BERLIN, 2026, 11, 9, 9, 0), false, false, "", "", "c");
            AgendaStore.Item endedNow = new AgendaStore.Item("Just ended", at(BERLIN, 2026, 11, 9, 9, 0), now, false, false, "", "", "c");
            assertEquals(midnight, WidgetTicker.nextRedraw(now, BERLIN, Arrays.asList(endedBefore, endedNow)));

            // All-day event and task due later today are skipped.
            AgendaStore.Item allDay = new AgendaStore.Item("Holiday", at(BERLIN, 2026, 11, 9, 0, 0), midnight, true, false, "", "", "c");
            AgendaStore.Item allDayMid = new AgendaStore.Item("Day item", at(BERLIN, 2026, 11, 9, 0, 0), at(BERLIN, 2026, 11, 9, 12, 0), true, false, "", "", "c");
            AgendaStore.Item task = new AgendaStore.Item("Pay bill", at(BERLIN, 2026, 11, 9, 11, 0), at(BERLIN, 2026, 11, 9, 11, 0), false, true, "", "", "c");
            assertEquals(midnight, WidgetTicker.nextRedraw(now, BERLIN, Arrays.asList(allDay, allDayMid, task)));

            // Event ending tomorrow (after midnight) yields midnight.
            AgendaStore.Item overnight = new AgendaStore.Item("Night shift", at(BERLIN, 2026, 11, 9, 22, 0), at(BERLIN, 2026, 11, 10, 6, 0), false, false, "", "", "c");
            assertEquals(midnight, WidgetTicker.nextRedraw(now, BERLIN, Collections.singletonList(overnight)));

            // Timed events ending later today pick the earliest end.
            long lunchEnd = at(BERLIN, 2026, 11, 9, 13, 0);
            long dinnerEnd = at(BERLIN, 2026, 11, 9, 19, 30);
            AgendaStore.Item lunch = new AgendaStore.Item("Lunch", at(BERLIN, 2026, 11, 9, 12, 0), lunchEnd, false, false, "", "", "c");
            AgendaStore.Item dinner = new AgendaStore.Item("Dinner", at(BERLIN, 2026, 11, 9, 18, 0), dinnerEnd, false, false, "", "", "c");
            assertEquals(lunchEnd, WidgetTicker.nextRedraw(now, BERLIN, Arrays.asList(endedBefore, allDay, task, overnight, dinner, lunch)));
        } finally {
            TimeZone.setDefault(before);
        }
    }

    @Test
    public void oldJobsAreCancelledOncePerInstalledVersion() {
        assertTrue(ReminderSyncWorker.needsLegacyWorkCleanup(-1L, 1004000L));
        assertFalse(ReminderSyncWorker.needsLegacyWorkCleanup(1004000L, 1004000L));
        assertTrue(ReminderSyncWorker.needsLegacyWorkCleanup(1004000L, 1004001L));
        // A version that cannot be read.
        assertTrue(ReminderSyncWorker.needsLegacyWorkCleanup(1004000L, 0L));
    }

    @Test
    public void theInstalledUpdateIsDeletedFromTheCache() throws Exception {
        File cache = Files.createTempDirectory("daybook-cache").toFile();
        File updates = new File(cache, "updates");
        assertTrue(updates.mkdirs() && new File(updates, "nested").mkdirs());
        try (FileOutputStream out = new FileOutputStream(new File(updates, "daybook-update.apk"))) {
            out.write(new byte[1024]);
        }
        assertTrue(new File(updates, "nested/x").createNewFile());
        assertTrue(BootReceiver.deleteRecursively(updates));
        assertFalse(updates.exists());
        assertTrue(cache.exists());
        assertTrue(BootReceiver.deleteRecursively(updates));
        assertTrue(BootReceiver.deleteRecursively(cache));
    }
}
