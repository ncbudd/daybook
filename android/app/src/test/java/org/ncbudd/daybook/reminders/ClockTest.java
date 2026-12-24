package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Daybook: the app's 12/24-hour setting in what Android draws and says. */
public class ClockTest {
    @Test
    public void followsTheAppAndThePhoneOnlyWhenTheAppDoes() {
        for (boolean phone : new boolean[] {true, false}) {
            assertTrue(Clock.is24("24h", phone));
            assertFalse(Clock.is24("12h", phone));
        }
        // "Automatic", and a value of a later version: the phone's.
        for (String own : new String[] {"auto", "", null, "36h"}) {
            assertTrue(Clock.is24(own, true));
            assertFalse(Clock.is24(own, false));
        }
    }
}
