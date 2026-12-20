package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.TimeZone;

/** Daybook: how the server's expanded events become rows of Android's calendar. */
public class PhoneCalendarMirrorTest {
    private TimeZone saved;

    @Before
    public void zone() {
        saved = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"));
    }

    @After
    public void restore() {
        TimeZone.setDefault(saved);
    }

    private static String cal(String... event) {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\n" + String.join("\r\n", event) + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    }

    @Test
    public void timedEventKeepsItsInstantAndPlace() {
        List<PhoneCalendarMirror.Row> rows = PhoneCalendarMirror.rowsOf(Collections.singletonList(cal(
            "UID:dentist", "SUMMARY:Dentist", "LOCATION:456 Oak Ave\\, Riverdale",
            "DTSTART:20261112T200000Z", "DTEND:20261112T204500Z")), "(No title)");
        assertEquals(1, rows.size());
        PhoneCalendarMirror.Row r = rows.get(0);
        assertEquals("Dentist", r.title);
        assertEquals("456 Oak Ave, Riverdale", r.location);
        assertEquals(1794513600000L, r.start);
        assertEquals(45 * 60000L, r.end - r.start);
        assertFalse(r.allDay);
        assertEquals("dentist|1794513600000", r.syncId);
    }

    @Test
    public void hiddenEventIsCopiedWithoutItsTitleOrPlace() {
        List<PhoneCalendarMirror.Row> rows = PhoneCalendarMirror.rowsOf(Collections.singletonList(cal(
            "UID:secret", "SUMMARY:Secret doctor visit", "LOCATION:Clinic", "X-DAYBOOK-HIDDEN:TRUE",
            "DTSTART:20261112T200000Z", "DTEND:20261112T204500Z")), "(No title)", "Hidden event", null);
        assertEquals("Hidden event", rows.get(0).title);
        assertEquals("", rows.get(0).location);
    }

    @Test
    public void declinedInvitationIsNotCopied() {
        java.util.Set<String> me = new java.util.HashSet<>(Collections.singletonList("me@example.com"));
        String declined = cal("UID:inv", "SUMMARY:Declined meeting", "ORGANIZER:mailto:boss@example.com",
            "ATTENDEE;PARTSTAT=DECLINED:mailto:ME@example.com", "DTSTART:20261112T200000Z", "DTEND:20261112T204500Z");
        assertEquals(0, PhoneCalendarMirror.rowsOf(Collections.singletonList(declined), "(No title)", "Hidden", me).size());
        assertEquals(1, PhoneCalendarMirror.rowsOf(Collections.singletonList(declined), "(No title)", "Hidden", null).size());
        String accepted = declined.replace("DECLINED", "ACCEPTED");
        assertEquals(1, PhoneCalendarMirror.rowsOf(Collections.singletonList(accepted), "(No title)", "Hidden", me).size());
    }

    @Test
    public void allDayEventRunsFromUtcMidnightToUtcMidnight() {
        List<PhoneCalendarMirror.Row> rows = PhoneCalendarMirror.rowsOf(Collections.singletonList(cal(
            "UID:trip", "SUMMARY:Trip", "DTSTART;VALUE=DATE:20261120", "DTEND;VALUE=DATE:20261123")), "(No title)");
        PhoneCalendarMirror.Row r = rows.get(0);
        assertTrue(r.allDay);
        assertEquals(1795132800000L, r.start); // 2026-11-20T00:00Z
        assertEquals(3 * 86400000L, r.end - r.start);
    }

    @Test
    public void allDayWithoutEndIsOneDay() {
        PhoneCalendarMirror.Row r = PhoneCalendarMirror.rowsOf(Collections.singletonList(cal(
            "UID:b", "SUMMARY:Birthday", "DTSTART;VALUE=DATE:20261201")), "(No title)").get(0);
        assertEquals(86400000L, r.end - r.start);
    }

    @Test
    public void untitledCancelledAndInstancesOfARepeat() {
        String instances = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VEVENT\r\nUID:gym\r\nRECURRENCE-ID:20261102T230000Z\r\nDTSTART:20261102T230000Z\r\nDTEND:20261103T000000Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:gym\r\nRECURRENCE-ID:20261104T230000Z\r\nDTSTART:20261104T230000Z\r\nDTEND:20261105T000000Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:off\r\nSTATUS:CANCELLED\r\nSUMMARY:Off\r\nDTSTART:20261106T150000Z\r\nEND:VEVENT\r\n"
            + "END:VCALENDAR\r\n";
        List<PhoneCalendarMirror.Row> rows = PhoneCalendarMirror.rowsOf(Collections.singletonList(instances), "(No title)");
        assertEquals(2, rows.size());
        assertEquals("(No title)", rows.get(0).title);
        assertFalse(rows.get(0).syncId.equals(rows.get(1).syncId));
    }

    @Test
    public void unexpandedRepeatIsRefused() {
        assertNull(PhoneCalendarMirror.rowsOf(Arrays.asList(cal("UID:r", "DTSTART:20261102T230000Z", "RRULE:FREQ=WEEKLY")), "x"));
    }

    @Test
    public void sameContentSameHashOtherwiseNot() {
        String a = cal("UID:a", "SUMMARY:One", "DTSTART:20261112T200000Z", "DTEND:20261112T210000Z");
        String b = cal("UID:a", "SUMMARY:Two", "DTSTART:20261112T200000Z", "DTEND:20261112T210000Z");
        String h1 = PhoneCalendarMirror.rowsOf(Collections.singletonList(a), "x").get(0).hash;
        String h2 = PhoneCalendarMirror.rowsOf(Collections.singletonList(a), "x").get(0).hash;
        String h3 = PhoneCalendarMirror.rowsOf(Collections.singletonList(b), "x").get(0).hash;
        assertEquals(h1, h2);
        assertFalse(h1.equals(h3));
    }

    @Test
    public void missingUidHiddenEventDoesNotHideOtherEvents() {
        String ics = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VEVENT\r\nSUMMARY:Secret\r\nX-DAYBOOK-HIDDEN:TRUE\r\nDTSTART:20261112T200000Z\r\nDTEND:20261112T204500Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nSUMMARY:Other no uid\r\nDTSTART:20261112T210000Z\r\nDTEND:20261112T214500Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:null\r\nSUMMARY:Literal null uid\r\nDTSTART:20261112T220000Z\r\nDTEND:20261112T224500Z\r\nEND:VEVENT\r\n"
            + "END:VCALENDAR\r\n";
        List<PhoneCalendarMirror.Row> rows = PhoneCalendarMirror.rowsOf(Collections.singletonList(ics), "(No title)", "Hidden event", null);
        assertEquals(3, rows.size());
        assertEquals("Hidden event", rows.get(0).title);
        assertEquals("Other no uid", rows.get(1).title);
        assertEquals("Literal null uid", rows.get(2).title);
    }
}
