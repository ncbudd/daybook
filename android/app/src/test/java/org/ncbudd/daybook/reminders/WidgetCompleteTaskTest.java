package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/** Daybook: marking a task done from the agenda widget's check. */
public class WidgetCompleteTaskTest {
    private static final long DAY = 24 * 3600000L;
    private static final long DUE = 1_800_000_000_000L;

    private static AgendaStore.Item task(String title, String cal, String uid, long due) {
        return new AgendaStore.Item(title, due, due, false, true, "#112233", "", cal, uid, false);
    }

    @Test
    public void completeExtrasCarryWhatDoneOnANotificationCarries() {
        Map<String, Object> x = WidgetActions.completeExtras("tasks", "uid-1", DUE, true, "America/New_York");
        assertEquals(WidgetActions.ACTION_COMPLETE_TASK, x.get(AgendaWidgetProvider.EXTRA_ACTION));
        assertEquals("tasks", x.get(DoneRequest.EXTRA_CAL));
        assertEquals("uid-1", x.get(DoneRequest.EXTRA_UID));
        assertEquals(DUE, x.get(DoneRequest.EXTRA_DUE));
        assertEquals(true, x.get(DoneRequest.EXTRA_FLOATING));
        assertEquals("America/New_York", x.get(DoneRequest.EXTRA_ZONE));
    }

    @Test
    public void openDayExtrasAreTheOnesTheRowTapAlwaysHad() {
        Map<String, Object> x = WidgetActions.openDayExtras(DUE);
        assertEquals(2, x.size());
        assertEquals(AgendaWidgetProvider.ACTION_OPEN_DAY, x.get(AgendaWidgetProvider.EXTRA_ACTION));
        assertEquals(DUE, x.get(AgendaWidgetProvider.EXTRA_DAY));
        assertTrue(WidgetActions.openDayExtras(0).isEmpty());
    }

    @Test
    public void theDoneKeyGivesTheNotificationOfTheSameTaskAndDueTime() {
        String reminderKey = "tasks|uid-1|" + DUE + "|-900000";
        assertEquals(Reminder.noticeIdFor(reminderKey), Reminder.noticeIdFor(WidgetActions.doneKey("tasks", "uid-1", DUE)));
        assertFalse(Reminder.noticeIdFor(reminderKey) == Reminder.noticeIdFor(WidgetActions.doneKey("tasks", "uid-2", DUE)));
    }

    @Test
    public void onlyATaskThatNamesItselfGetsACheck() {
        assertTrue(task("Bins", "tasks", "u1", DUE).completable());
        assertFalse(task("Bins", "tasks", "", DUE).completable());
        assertFalse(task("Bins", "", "u1", DUE).completable());
        // An event never does, whatever it carries.
        assertFalse(new AgendaStore.Item("Dentist", DUE, DUE + 1, false, false, "", "", "cal", "u1", false).completable());
    }

    @Test
    public void taskRowsCarryWhatTheCheckNeeds() {
        long day = DUE - DUE % DAY;
        AgendaStore.Item item = new AgendaStore.Item("Bins", DUE, DUE, false, true, "#112233", "", "tasks", "u1", true);
        AgendaWidgetService.Row row = AgendaWidgetService.Row.task("9:00", "Bins", "#112233", false, day, item);
        assertTrue(row.completable());
        assertEquals("tasks", row.calendar);
        assertEquals("u1", row.uid);
        assertEquals(DUE, row.due);
        assertTrue(row.floating);
        assertEquals(day, row.day);
        // A task stored by an earlier version has no UID: no check, the row still opens its day.
        AgendaWidgetService.Row old = AgendaWidgetService.Row.task("9:00", "Old", "", false, day, task("Old", "tasks", "", DUE));
        assertFalse(old.completable());
        assertEquals(day, old.day);
    }

    @Test
    public void storedRowsKeepTheirUidAndOldRowsStayReadable() throws Exception {
        AgendaStore.Item item = new AgendaStore.Item("Bins", DUE, DUE, true, true, "#112233", "", "tasks", "u1", true);
        AgendaStore.Item back = AgendaStore.Item.fromJson(item.toJson());
        assertEquals("u1", back.uid);
        assertTrue(back.floating);
        assertTrue(back.completable());
        // A row written before the check existed.
        JSONObject old = new JSONObject().put("title", "Old").put("start", DUE).put("end", DUE).put("task", true).put("cal", "tasks");
        AgendaStore.Item oldItem = AgendaStore.Item.fromJson(old);
        assertEquals("", oldItem.uid);
        assertFalse(oldItem.completable());
        assertEquals("Old", oldItem.title);
        // The app's list parses with the new fields too.
        List<AgendaStore.Item> parsed = AgendaStore.parse(new JSONArray().put(item.toJson()).put(old));
        assertEquals(2, parsed.size());
    }

    @Test
    public void removingATaskTakesOnlyThatTaskAtThatDueTime() {
        AgendaStore.Item a = task("A", "tasks", "u1", DUE);
        AgendaStore.Item sameLater = task("A", "tasks", "u1", DUE + DAY);
        AgendaStore.Item other = task("B", "tasks", "u2", DUE);
        AgendaStore.Item elsewhere = task("A", "work", "u1", DUE);
        List<AgendaStore.Item> left = AgendaStore.without(Arrays.asList(a, sameLater, other, elsewhere), "tasks", "u1", DUE);
        assertEquals(Arrays.asList(sameLater, other, elsewhere), left);
    }

    @Test
    public void aTaskWaitingForTheAppStaysOffTheAgendaUntilTheAppHasDealtWithIt() throws Exception {
        AgendaStore.Item repeating = task("Water plants", "tasks", "u1", DUE);
        AgendaStore.Item next = task("Water plants", "tasks", "u1", DUE + 7 * DAY);
        AgendaStore.Item other = task("Bins", "tasks", "u2", DUE);
        List<AgendaStore.Item> all = new ArrayList<>(Arrays.asList(repeating, next, other));
        JSONArray pending = new JSONArray().put(new JSONObject().put("id", "x").put("cal", "tasks").put("uid", "u1").put("due", DUE));
        assertEquals(Arrays.asList(next, other), AgendaStore.withoutDone(all, pending));
        // Once the app acknowledged it the queue is empty and the next date shows.
        assertEquals(all, AgendaStore.withoutDone(all, new JSONArray()));
        // An entry without a due time hides the task whatever its date.
        JSONArray undated = new JSONArray().put(new JSONObject().put("id", "y").put("cal", "tasks").put("uid", "u2"));
        assertEquals(Arrays.asList(repeating, next), AgendaStore.withoutDone(all, undated));
        assertEquals(Collections.emptyList(), AgendaStore.withoutDone(Collections.emptyList(), pending));
    }

    @Test
    public void aFloatingTaskRemembersTheZoneItsDueTimeWasWorkedOutIn() throws Exception {
        java.util.TimeZone before = java.util.TimeZone.getDefault();
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("America/New_York"));
            AgendaStore.Item floating = new AgendaStore.Item("Pay", DUE, DUE, false, true, "", "", "tasks", "uid-1", true);
            assertEquals("America/New_York", floating.zone);
            // Stored, and read back after the device has moved: the row still says the old zone.
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Europe/Berlin"));
            AgendaStore.Item back = AgendaStore.Item.fromJson(new JSONObject(floating.toJson().toString()));
            assertEquals("America/New_York", back.zone);
            assertEquals("America/New_York", AgendaWidgetService.Row.task("", "Pay", "", false, 0, back).zone);
            // Not floating: no zone is kept.
            assertEquals("", new AgendaStore.Item("Pay", DUE, DUE, false, true, "", "", "tasks", "uid-1", false).zone);
        } finally {
            java.util.TimeZone.setDefault(before);
        }
    }

    @Test
    public void pendingDoneMatchesAFloatingTaskAfterATimeZoneChange() throws Exception {
        java.util.TimeZone before = java.util.TimeZone.getDefault();
        try {
            java.util.TimeZone ny = java.util.TimeZone.getTimeZone("America/New_York");
            java.util.TimeZone berlin = java.util.TimeZone.getTimeZone("Europe/Berlin");
            java.util.TimeZone.setDefault(ny);
            AgendaStore.Item floating = new AgendaStore.Item("Pay", DUE, DUE, false, true, "", "", "tasks", "uid-1", true);
            // Device moves to Berlin: PendingDone.peek() normalizes due to Berlin, and AgendaStore.withoutDone() must still match the NY item.
            java.util.TimeZone.setDefault(berlin);
            long berlinDue = ReminderStore.inZone(DUE, true, "America/New_York", berlin);
            JSONArray pending = new JSONArray().put(new JSONObject().put("id", "x").put("cal", "tasks").put("uid", "uid-1").put("due", berlinDue));
            assertEquals(Collections.emptyList(), AgendaStore.withoutDone(Collections.singletonList(floating), pending));
        } finally {
            java.util.TimeZone.setDefault(before);
        }
    }

    @Test
    public void withoutAndWidgetRowsNormalizeFloatingTasksAcrossTimeZones() {
        java.util.TimeZone before = java.util.TimeZone.getDefault();
        try {
            java.util.TimeZone ny = java.util.TimeZone.getTimeZone("America/New_York");
            java.util.TimeZone berlin = java.util.TimeZone.getTimeZone("Europe/Berlin");
            java.util.TimeZone.setDefault(ny);
            java.util.Calendar nyCal = java.util.Calendar.getInstance(ny);
            nyCal.clear();
            nyCal.set(2026, java.util.Calendar.NOVEMBER, 5, 9, 0, 0);
            long nyNineAm = nyCal.getTimeInMillis();
            AgendaStore.Item floating = new AgendaStore.Item("Pay", nyNineAm, nyNineAm, false, true, "", "", "tasks", "uid-1", true);

            // Device moves to Berlin: normalized due time is 09:00 Berlin on Nov 5.
            java.util.TimeZone.setDefault(berlin);
            long berlinNineAm = ReminderStore.inZone(nyNineAm, true, "America/New_York", berlin);
            assertEquals(Collections.emptyList(), AgendaStore.without(Collections.singletonList(floating), "tasks", "uid-1", berlinNineAm));

            java.util.Calendar berlinNoon = java.util.Calendar.getInstance(berlin);
            berlinNoon.clear();
            berlinNoon.set(2026, java.util.Calendar.NOVEMBER, 5, 8, 0, 0);
            final long[] formattedMillis = {-1L};
            AgendaWidgetService.Words words = new AgendaWidgetService.Words() {
                @Override
                public String time(long millis) {
                    formattedMillis[0] = millis;
                    return "09:00";
                }

                @Override
                public String day(long dayStart, int index) {
                    return "D" + index;
                }
            };
            List<AgendaWidgetService.Row> rows = AgendaWidgetService.rows(Collections.singletonList(floating), berlinNoon.getTimeInMillis(), words);
            assertEquals(2, rows.size());
            assertEquals("Pay", rows.get(1).title);
            assertFalse(rows.get(1).overdue);
            assertEquals(berlinNineAm, formattedMillis[0]);
        } finally {
            java.util.TimeZone.setDefault(before);
        }
    }
}
