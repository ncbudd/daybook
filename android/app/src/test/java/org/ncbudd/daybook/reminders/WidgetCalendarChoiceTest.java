package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

/** Daybook: what the widget's settings screen saves for the calendars. */
public class WidgetCalendarChoiceTest {
    private static final Set<String> BEFORE = new LinkedHashSet<>(Arrays.asList("a", "b"));

    @Test
    public void savingBeforeTheCalendarsLoadedKeepsTheChoiceTheWidgetHad() {
        // No boxes yet: 0 of 0 would read as "everything ticked".
        assertEquals(BEFORE, WidgetOptions.chosenCalendars(false, false, Collections.emptyList(), Collections.emptyList(), BEFORE));
        assertNull(WidgetOptions.chosenCalendars(false, false, Collections.emptyList(), Collections.emptyList(), null));
    }

    @Test
    public void tickingAllOrEveryBoxMeansAll() {
        assertNull(WidgetOptions.chosenCalendars(true, true, Arrays.asList("a", "b"), Arrays.asList(false, false), BEFORE));
        assertNull(WidgetOptions.chosenCalendars(false, true, Arrays.asList("a", "b"), Arrays.asList(true, true), BEFORE));
    }

    @Test
    public void someBoxesAreTheChoice() {
        assertEquals(Collections.singleton("b"), WidgetOptions.chosenCalendars(false, true, Arrays.asList("a", "b"), Arrays.asList(false, true), null));
    }
}
