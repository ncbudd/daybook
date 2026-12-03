package org.ncbudd.daybook;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CalendarIntentsTest {

    @Test
    public void readsTheTimeOfATimePath() {
        assertEquals(1796918400000L, CalendarIntents.timeFromPath("/time/1796918400000"));
        assertEquals(1796918400000L, CalendarIntents.timeFromPath("/time/1796918400000/"));
    }

    @Test
    public void refusesOtherPathsAndNonsense() {
        assertEquals(-1, CalendarIntents.timeFromPath(null));
        assertEquals(-1, CalendarIntents.timeFromPath("/events/12"));
        assertEquals(-1, CalendarIntents.timeFromPath("/time/"));
        assertEquals(-1, CalendarIntents.timeFromPath("/time/-5"));
        assertEquals(-1, CalendarIntents.timeFromPath("/time/12abc"));
        assertEquals(-1, CalendarIntents.timeFromPath("/time/1796918400000/extra"));
        assertEquals(-1, CalendarIntents.timeFromPath("/time/9999999999999999999"));
        // Year 2300: not a date anyone means.
        assertEquals(-1, CalendarIntents.timeFromPath("/time/10413792000000"));
    }

    @Test
    public void plausibleTimes() {
        assertTrue(CalendarIntents.plausibleTime(0));
        assertTrue(CalendarIntents.plausibleTime(1796918400000L));
        assertFalse(CalendarIntents.plausibleTime(Long.MIN_VALUE));
        assertFalse(CalendarIntents.plausibleTime(Long.MAX_VALUE));
    }

    @Test
    public void cleansText() {
        assertEquals("Dinner", CalendarIntents.clean("  Dinner \n", 500));
        assertNull(CalendarIntents.clean("   ", 500));
        assertNull(CalendarIntents.clean(null, 500));
        assertNull(CalendarIntents.clean(42, 500));
        assertEquals("abc", CalendarIntents.clean("abcdef", 3));
        // A cut never leaves half of a surrogate pair.
        assertEquals("ab", CalendarIntents.clean("ab😀", 3));
    }
}
