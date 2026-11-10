package pl.patrykpro.calendar.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.TimeZone;

/**
 * Daybook: the "Leave now" reminder of an event with a travel time
 * (X-PATRYKPRO-TRAVEL), by the same rules as the app (src/lib/travel.ts
 * leaveNowAt, src/lib/reminders.ts leaveNowReminder; the cases mirror
 * src/lib/travel.test.ts).
 */
public class TravelReminderTest {
    private static final String ALARM_15_MIN = "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\n";
    private static final String ALARM_30_MIN = "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT30M\r\nEND:VALARM\r\n";

    private static String event(String uid, String lines) {
        return "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:" + uid + "\r\n" + lines + "END:VEVENT\r\nEND:VCALENDAR\r\n";
    }

    private static long utc(int year, int month, int day, int hour, int minute) {
        Calendar c = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
        c.clear();
        c.set(year, month, day, hour, minute, 0);
        return c.getTimeInMillis();
    }

    private static List<Reminder> collect(String ics) {
        List<Reminder> out = new ArrayList<>();
        assertTrue(ReminderSyncWorker.collectEvents("cal", ics, 0, Long.MAX_VALUE, "(no title)", "Hidden event", null, "Leave now: %1$s", out));
        return out;
    }

    private static Reminder leave(List<Reminder> out) {
        for (Reminder r : out) if (r.key.contains("|leave")) return r;
        return null;
    }

    @Test
    public void readsTravelTimeAsTheAppDoes() {
        assertEquals(Integer.valueOf(30), ReminderSyncWorker.travelMinutes("30"));
        assertEquals(Integer.valueOf(45), ReminderSyncWorker.travelMinutes(" 45 "));
        assertEquals(Integer.valueOf(1), ReminderSyncWorker.travelMinutes("1"));
        assertEquals(Integer.valueOf(720), ReminderSyncWorker.travelMinutes("720"));
        assertNull(ReminderSyncWorker.travelMinutes(null));
        assertNull(ReminderSyncWorker.travelMinutes(""));
        assertNull(ReminderSyncWorker.travelMinutes("0"));
        assertNull(ReminderSyncWorker.travelMinutes("721"));
        assertNull(ReminderSyncWorker.travelMinutes("-5"));
        assertNull(ReminderSyncWorker.travelMinutes("1.5"));
        assertNull(ReminderSyncWorker.travelMinutes("abc"));
        assertNull(ReminderSyncWorker.travelMinutes("PT30M"));
        assertNull(ReminderSyncWorker.travelMinutes("99999"));
    }

    @Test
    public void leaveNowIsTheStartMinusTheTravelTimeUnlessAReminderIsThere() {
        long start = utc(2026, Calendar.NOVEMBER, 12, 18, 0);
        assertEquals(Long.valueOf(start - 30 * 60000L), ReminderSyncWorker.leaveNowAt(start, false, 30, Collections.singleton(-15 * 60000L)));
        assertNull(ReminderSyncWorker.leaveNowAt(start, false, 30, new HashSet<>(java.util.Arrays.asList(-15 * 60000L, -30 * 60000L))));
        assertNull(ReminderSyncWorker.leaveNowAt(start, true, 30, Collections.emptySet()));
        assertNull(ReminderSyncWorker.leaveNowAt(start, false, null, Collections.emptySet()));
    }

    @Test
    public void anEventWithTravelTimeGetsALeaveNowReminder() throws Exception {
        long start = utc(2026, Calendar.NOVEMBER, 12, 18, 0);
        List<Reminder> out = collect(event("gym", "SUMMARY:Gym\r\nLOCATION:Main St 5\r\nDTSTART:20261112T180000Z\r\nDTEND:20261112T191500Z\r\nX-PATRYKPRO-TRAVEL:30\r\n" + ALARM_15_MIN));
        assertEquals(2, out.size());
        Reminder r = leave(out);
        assertNotNull(r);
        assertEquals("Leave now: Gym", r.title);
        assertEquals("Main St 5", r.body);
        assertEquals(start - 30 * 60000L, r.at);
        assertEquals(start, r.start);
        assertFalse(r.allDay);
        assertFalse(r.floating);
        assertEquals("cal|gym|" + start + "|leave30", r.key);
        // Never taken for an offset of an earlier key form, and shares the event's notification.
        assertNull(ReminderStore.earlierKey(r.key));
        assertEquals(Reminder.noticeIdFor("cal|gym|" + start + "|-900000"), r.noticeId());
        // Survives the store.
        Reminder back = Reminder.fromJson(new JSONObject(r.toJson().toString()));
        assertNotNull(back);
        assertEquals(r.key, back.key);
        assertEquals(r.at, back.at);
    }

    @Test
    public void neverTwoNotificationsAtTheSameMoment() {
        List<Reminder> out = collect(event("e", "SUMMARY:Dentist\r\nDTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:30\r\n" + ALARM_30_MIN));
        assertEquals(1, out.size());
        assertNull(leave(out));
        // An alarm relative to the end that lands on the same moment counts too.
        out = collect(event("e", "SUMMARY:Dentist\r\nDTSTART:20261112T180000Z\r\nDTEND:20261112T190000Z\r\nX-PATRYKPRO-TRAVEL:30\r\n"
            + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER;RELATED=END:-PT90M\r\nEND:VALARM\r\n"));
        assertEquals(1, out.size());
        assertNull(leave(out));
    }

    @Test
    public void noLeaveNowForAllDayCancelledOrUnreadable() {
        assertNull(leave(collect(event("a", "SUMMARY:Trip\r\nDTSTART;VALUE=DATE:20261112\r\nX-PATRYKPRO-TRAVEL:30\r\n"))));
        assertTrue(collect(event("c", "STATUS:CANCELLED\r\nDTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:30\r\n")).isEmpty());
        assertTrue(collect(event("x", "DTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:soon\r\n")).isEmpty());
        assertTrue(collect(event("y", "DTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:0\r\n")).isEmpty());
        // Without any reminder of its own it still gets the one to leave.
        assertEquals(1, collect(event("z", "DTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:90\r\n")).size());
    }

    @Test
    public void followsTheEventsRulesForTitlePlaceClockAndWindow() {
        // A hidden event is named as such, without its place.
        Reminder hidden = leave(collect(event("h", "SUMMARY:Secret\r\nLOCATION:Somewhere\r\nX-PATRYKPRO-HIDDEN:TRUE\r\nDTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:15\r\n")));
        assertNotNull(hidden);
        assertEquals("Leave now: Hidden event", hidden.title);
        assertEquals("", hidden.body);
        // No title: the untitled text.
        assertEquals("Leave now: (no title)", leave(collect(event("u", "DTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:15\r\n"))).title);
        // A time without a zone follows the clock on the wall.
        assertTrue(leave(collect(event("f", "DTSTART:20261112T180000\r\nX-PATRYKPRO-TRAVEL:15\r\n"))).floating);
        // Persistent events keep their notification.
        Reminder standing = leave(collect(event("p", "DTSTART:20261112T180000Z\r\nX-PATRYKPRO-PERSISTENT:TRUE\r\nX-PATRYKPRO-TRAVEL:15\r\n")));
        assertTrue(standing.persistent);
        // Outside the window: none.
        List<Reminder> out = new ArrayList<>();
        long start = utc(2026, Calendar.NOVEMBER, 12, 18, 0);
        ReminderSyncWorker.collectEvents("cal", event("w", "DTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:30\r\n"), start - 20 * 60000L, Long.MAX_VALUE, "", "", null, "Leave now: %1$s", out);
        assertTrue(out.isEmpty());
        // A title with a placeholder-like text is taken as it is.
        assertEquals("Leave now: 100% %1$s", leave(collect(event("t", "SUMMARY:100% %1$s\r\nDTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:15\r\n"))).title);
    }

    @Test
    public void eachInstanceUsesItsOwnTravelTime() {
        // A server that expands a series copies the master's onto its instances; an override has its own.
        String ics = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VEVENT\r\nUID:s\r\nSUMMARY:Class\r\nDTSTART:20261112T180000Z\r\nRECURRENCE-ID:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:20\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:s\r\nSUMMARY:Class\r\nDTSTART:20261119T190000Z\r\nRECURRENCE-ID:20261119T180000Z\r\nX-PATRYKPRO-TRAVEL:45\r\nEND:VEVENT\r\n"
            + "END:VCALENDAR\r\n";
        List<Reminder> out = collect(ics);
        assertEquals(2, out.size());
        assertEquals(utc(2026, Calendar.NOVEMBER, 12, 17, 40), out.get(0).at);
        assertEquals(utc(2026, Calendar.NOVEMBER, 19, 18, 15), out.get(1).at);
    }

    @Test
    public void theOldEntryPointsUseTheEnglishTitle() {
        List<Reminder> out = new ArrayList<>();
        ReminderSyncWorker.collectEvents("cal", event("o", "SUMMARY:Gym\r\nDTSTART:20261112T180000Z\r\nX-PATRYKPRO-TRAVEL:30\r\n"), 0, Long.MAX_VALUE, "", out);
        assertEquals("Leave now: Gym", out.get(0).title);
    }
}
