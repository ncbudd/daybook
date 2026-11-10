package pl.patrykpro.calendar.reminders;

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
    private static final TimeZone WARSAW = TimeZone.getTimeZone("Europe/Warsaw");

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
        assertEquals(at(WARSAW, 2026, 11, 10, 0, 0), WidgetTicker.nextLocalMidnight(at(WARSAW, 2026, 11, 9, 23, 59), WARSAW));
        assertEquals(at(WARSAW, 2026, 11, 11, 0, 0), WidgetTicker.nextLocalMidnight(at(WARSAW, 2026, 11, 10, 0, 0), WARSAW));
        // Days of 23 and 25 hours (Warsaw's clock changes, 2027-03-28 and 2026-10-25).
        long march = WidgetTicker.nextLocalMidnight(at(WARSAW, 2027, 3, 28, 0, 30), WARSAW);
        assertEquals(at(WARSAW, 2027, 3, 29, 0, 0), march);
        assertEquals(23 * 3600_000L, march - at(WARSAW, 2027, 3, 28, 0, 0));
        long october = WidgetTicker.nextLocalMidnight(at(WARSAW, 2026, 10, 25, 12, 0), WARSAW);
        assertEquals(25 * 3600_000L, october - at(WARSAW, 2026, 10, 25, 0, 0));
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
