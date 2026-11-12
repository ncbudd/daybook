package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.Locale;
import java.util.TimeZone;

/**
 * How a reminder names the time of its item, worded at the moment the
 * notification is shown: "Heute um 18:00", "Morgen um 9:00",
 * "Donnerstag um 18:00", further away the short date.
 */
public class RelativeWhenTest {
    private static final TimeZone BERLIN = TimeZone.getTimeZone("Europe/Berlin");
    private static final TimeZone NEW_YORK = TimeZone.getTimeZone("America/New_York");
    private static final Locale DE = Locale.GERMANY;

    /** German words (a locale of RelativeWhen) and the words of res/values/strings_when.xml. */
    private static final RelativeWhen.Words GERMAN = new RelativeWhen.Words("Heute", "Morgen", "Gestern", "%1$s um %2$s");
    private static final RelativeWhen.Words ENGLISH = new RelativeWhen.Words("Today", "Tomorrow", "Yesterday", "%1$s at %2$s");

    private static final RelativeWhen DE_24 = new RelativeWhen(DE, BERLIN, GERMAN, "H:mm", "d MMM", "d MMM y");
    private static final RelativeWhen GB_24 = new RelativeWhen(Locale.UK, BERLIN, ENGLISH, "H:mm", "d MMM", "d MMM y");
    private static final RelativeWhen US_12 = new RelativeWhen(Locale.US, NEW_YORK, ENGLISH, "h:mm a", "MMM d", "MMM d, y");

    private static long at(TimeZone zone, int year, int month, int day, int hour, int minute) {
        Calendar c = new GregorianCalendar(zone, Locale.ROOT);
        c.clear();
        c.set(year, month - 1, day, hour, minute, 0);
        return c.getTimeInMillis();
    }

    /** Thursday 15 October 2026, 17:00 in Berlin: when the reminder fired. */
    private static final long NOW = at(BERLIN, 2026, 10, 15, 17, 0);

    @Test
    public void namesTodayTomorrowAndYesterday() {
        assertEquals("Heute um 18:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 15, 18, 0), false));
        assertEquals("Morgen um 9:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 16, 9, 0), false));
        assertEquals("Gestern um 18:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 14, 18, 0), false));
        assertEquals("Today at 18:00", GB_24.format(NOW, at(BERLIN, 2026, 10, 15, 18, 0), false));
        assertEquals("Tomorrow at 9:00", GB_24.format(NOW, at(BERLIN, 2026, 10, 16, 9, 0), false));
        assertEquals("Yesterday at 18:00", GB_24.format(NOW, at(BERLIN, 2026, 10, 14, 18, 0), false));
        // Earlier today is still today: a reminder shown late says so.
        assertEquals("Heute um 0:30", DE_24.format(NOW, at(BERLIN, 2026, 10, 15, 0, 30), false));
    }

    @Test
    public void namesTheRestOfTheComingWeekByItsDays() {
        assertEquals("Samstag um 18:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 17, 18, 0), false));
        assertEquals("Montag um 8:15", DE_24.format(NOW, at(BERLIN, 2026, 10, 19, 8, 15), false));
        assertEquals("Mittwoch um 18:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 21, 18, 0), false));
        assertEquals("Saturday at 18:00", GB_24.format(NOW, at(BERLIN, 2026, 10, 17, 18, 0), false));
        // A week ahead would share today's name: it gets its date.
        assertEquals("22 Okt. um 18:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 22, 18, 0), false));
        assertEquals("22 Oct at 18:00", GB_24.format(NOW, at(BERLIN, 2026, 10, 22, 18, 0), false));
    }

    @Test
    public void givesTheDateFurtherAwayWithTheYearWhenItIsAnother() {
        assertEquals("13 Okt. um 18:00", DE_24.format(NOW, at(BERLIN, 2026, 10, 13, 18, 0), false));
        assertEquals("5 Jan. 2027 um 9:00", DE_24.format(NOW, at(BERLIN, 2027, 1, 5, 9, 0), false));
        assertEquals("5 Jan 2027", GB_24.format(NOW, at(BERLIN, 2027, 1, 5, 0, 0), true));
    }

    @Test
    public void namesTheDayAloneForAnItemOfWholeDays() {
        assertEquals("Heute", DE_24.format(NOW, at(BERLIN, 2026, 10, 15, 0, 0), true));
        assertEquals("Morgen", DE_24.format(NOW, at(BERLIN, 2026, 10, 16, 0, 0), true));
        assertEquals("Montag", DE_24.format(NOW, at(BERLIN, 2026, 10, 19, 0, 0), true));
        assertEquals("30 Okt.", DE_24.format(NOW, at(BERLIN, 2026, 10, 30, 0, 0), true));
        assertEquals("Tomorrow", GB_24.format(NOW, at(BERLIN, 2026, 10, 16, 0, 0), true));
    }

    @Test
    public void followsTheClockAndTheOrderOfTheLanguage() {
        long now = at(NEW_YORK, 2026, 10, 15, 8, 0);
        assertEquals("Today at 6:00 PM", US_12.format(now, at(NEW_YORK, 2026, 10, 15, 18, 0), false));
        assertEquals("Tomorrow at 9:05 AM", US_12.format(now, at(NEW_YORK, 2026, 10, 16, 9, 5), false));
        assertEquals("Oct 30 at 9:00 AM", US_12.format(now, at(NEW_YORK, 2026, 10, 30, 9, 0), false));
    }

    @Test
    public void countsCalendarDaysAcrossMidnightAndTheChangeOfTime() {
        // A minute to midnight, an event a few minutes after: tomorrow.
        long late = at(BERLIN, 2026, 10, 15, 23, 59);
        assertEquals("Morgen um 0:01", DE_24.format(late, at(BERLIN, 2026, 10, 16, 0, 1), false));
        // The clocks go back in the night to 25 October: that day has 25 hours, still one day.
        long saturday = at(BERLIN, 2026, 10, 24, 23, 30);
        assertEquals("Morgen um 23:00", DE_24.format(saturday, at(BERLIN, 2026, 10, 25, 23, 0), false));
        assertEquals("Montag um 0:30", DE_24.format(saturday, at(BERLIN, 2026, 10, 26, 0, 30), false));
        // The days are the device's: in New York the same instant is still the evening before.
        assertEquals("Today at 7:00 PM", US_12.format(at(NEW_YORK, 2026, 10, 15, 8, 0), at(BERLIN, 2026, 10, 16, 1, 0), false));
    }

    @Test
    public void saysTheHourAsOneSaysIt() {
        assertEquals("H:mm", RelativeWhen.unpadded("HH:mm"));
        assertEquals("H.mm", RelativeWhen.unpadded("HH.mm"));
        assertEquals("h:mm a", RelativeWhen.unpadded("hh:mm a"));
        assertEquals("h:mm a", RelativeWhen.unpadded("h:mm a"));
    }
}
