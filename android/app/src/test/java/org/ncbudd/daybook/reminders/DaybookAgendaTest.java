package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

import org.ncbudd.daybook.vault.MemoryValues;
import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.TestKeys;

/** Daybook: the agenda of the widget and the morning summary. */
public class DaybookAgendaTest {
    private static final long HOUR = 3600000L;
    private static final long DAY = 24 * HOUR;
    private TimeZone saved;

    @Before
    public void utc() {
        saved = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
    }

    @After
    public void restore() {
        TimeZone.setDefault(saved);
    }

    /** Thursday 5 November 2026, 00:00 UTC. */
    private static long thursday() {
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(2026, Calendar.NOVEMBER, 5, 0, 0, 0);
        return c.getTimeInMillis();
    }

    private static AgendaStore.Item event(String title, long start, long end) {
        return new AgendaStore.Item(title, start, end, false, false, "#9c4219", "", "cal");
    }

    private static AgendaStore.Item allDay(String title, long day) {
        return new AgendaStore.Item(title, day, day + DAY, true, false, "", "", "cal");
    }

    private static AgendaStore.Item task(String title, long due, boolean allDay) {
        return new AgendaStore.Item(title, due, due, allDay, true, "", "", "tasks");
    }

    private static final MorningSummary.TimeText HOURS = millis -> ((millis % DAY) / HOUR) + ":00";

    @Test
    public void summaryListsTheDayInOrderWithOverdueTasks() {
        long day = thursday();
        List<AgendaStore.Item> items = new ArrayList<>(Arrays.asList(
            task("Pay rent", day - 2 * DAY, true),
            allDay("Election Day", day),
            event("Dentist", day + 11 * HOUR, day + 12 * HOUR),
            task("Weight", day, true),
            event("Tomorrow's thing", day + DAY + 9 * HOUR, day + DAY + 10 * HOUR),
            task("Later", day + 3 * DAY, true)));
        AgendaStore.sort(items);
        MorningSummary.Content c = MorningSummary.build(items, day, day + DAY, HOURS);
        assertEquals("Today: 2 events, 2 tasks", c.title);
        assertEquals(Arrays.asList("All day · Election Day", "11:00 · Dentist", "Overdue · Pay rent", "Task · Weight"), c.lines);
    }

    @Test
    public void summarySplitsOutTheTasksThatCanBeMarkedDone() {
        long day = thursday();
        List<AgendaStore.Item> items = new ArrayList<>(Arrays.asList(
            new AgendaStore.Item("Weight", day - DAY, day - DAY, true, true, "", "", "tasks", "w-1", false),
            allDay("GC pet sitting", day),
            event("Open house", day + 13 * HOUR, day + 15 * HOUR),
            new AgendaStore.Item("Zeus heartworm", day + 9 * HOUR, day + 9 * HOUR, false, true, "", "", "tasks", "z-1", false),
            task("Old task", day, true)));
        AgendaStore.sort(items);
        MorningSummary.Content c = MorningSummary.build(items, day, day + DAY, HOURS);
        assertEquals("Today: 2 events, 3 tasks", c.title);
        assertEquals(2, c.tasks.size());
        assertEquals("Weight", c.tasks.get(0).item.title);
        assertEquals("Overdue", c.tasks.get(0).when);
        assertEquals("Zeus heartworm", c.tasks.get(1).item.title);
        assertEquals("Due 9:00", c.tasks.get(1).when);
        // The events stay together, with the task that names no UID (an earlier version's row).
        assertEquals(Arrays.asList("All day · GC pet sitting", "13:00 · Open house", "Task · Old task"), c.rest);
        assertEquals(5, c.lines.size());
    }

    /** Android shows an app 50 notifications at most and drops the rest silently, later reminders among them. */
    @Test
    public void summaryGivesOnlySoManyTasksANotificationAndListsTheRest() {
        long day = thursday();
        List<AgendaStore.Item> items = new ArrayList<>();
        for (int i = 0; i < 60; i++) items.add(new AgendaStore.Item("Task " + i, day - DAY, day - DAY, true, true, "", "", "tasks", "u-" + i, false));
        MorningSummary.Content c = MorningSummary.build(items, day, day + DAY, HOURS);
        assertEquals("Today: 60 tasks", c.title);
        assertEquals(MorningSummary.MAX_TASK_NOTES, c.tasks.size());
        assertEquals(60 - MorningSummary.MAX_TASK_NOTES, c.rest.size());
        assertEquals(60, c.lines.size());
    }

    @Test
    public void summaryOfAnEmptyDaySaysSo() {
        long day = thursday();
        MorningSummary.Content c = MorningSummary.build(Collections.singletonList(event("Next week", day + 7 * DAY, day + 7 * DAY + HOUR)), day, day + DAY, HOURS);
        assertEquals("Nothing on the calendar today", c.title);
        assertTrue(c.lines.isEmpty());
        assertEquals("Today: 1 task", MorningSummary.build(Collections.singletonList(task("Weight", day, true)), day, day + DAY, HOURS).title);
    }

    @Test
    public void summaryNamesThePlaceShort() {
        long day = thursday();
        AgendaStore.Item dentist = new AgendaStore.Item("Dentist", day + 11 * HOUR, day + 12 * HOUR, false, false, "", "Pinewood Dentistry, 775 Johnson Ferry Rd NE, Atlanta", "cal");
        assertEquals("11:00 · Dentist — Pinewood Dentistry", MorningSummary.build(Collections.singletonList(dentist), day, day + DAY, HOURS).lines.get(0));
    }

    @Test
    public void summariesAreSetForTheComingMornings() {
        long now = thursday() + 8 * HOUR; // past today's 7:00
        List<Reminder> r = MorningSummary.reminders(true, 7 * 60, now);
        assertEquals(MorningSummary.DAYS_AHEAD, r.size());
        assertEquals("daybook-summary|2026-11-06", r.get(0).key);
        assertEquals(thursday() + DAY + 7 * HOUR, r.get(0).at);
        assertTrue(r.get(0).floating);
        assertTrue(MorningSummary.isSummary(r.get(0).key));
        assertEquals(MorningSummary.DAYS_AHEAD + 1, MorningSummary.reminders(true, 7 * 60, thursday()).size());
        assertTrue(MorningSummary.reminders(false, 7 * 60, now).isEmpty());
    }

    @Test
    public void aRefreshReplacesOnlyTheCalendarsItFetched() {
        long day = thursday();
        List<AgendaStore.Item> current = Arrays.asList(
            new AgendaStore.Item("Old", day, day + HOUR, false, false, "", "", "a"),
            new AgendaStore.Item("Local", day, day + HOUR, false, false, "", "", "local"));
        Map<String, List<AgendaStore.Item>> fresh = new HashMap<>();
        fresh.put("a", Collections.singletonList(new AgendaStore.Item("New", day + HOUR, day + 2 * HOUR, false, false, "", "", "a")));
        List<AgendaStore.Item> merged = AgendaStore.merged(current, fresh);
        assertEquals(2, merged.size());
        assertEquals("Local", merged.get(0).title);
        assertEquals("New", merged.get(1).title);
    }

    @Test
    public void aDayThatCannotBeReadIsNotCalledEmpty() throws Exception {
        TestKeys keys = new TestKeys();
        SecretVault vault = new SecretVault(new MemoryValues(), keys);
        vault.putString("daybook.agenda", "{\"items\":[{\"title\":\"Dentist\",\"start\":1000}]}");
        keys.unavailable = true;
        List<AgendaStore.Item> items = AgendaStore.read(vault);
        assertNull(items);
        MorningSummary.Content summary = MorningSummary.build(items, 0, 86400000L, String::valueOf);
        assertEquals("Your day", summary.title);
        assertEquals(List.of("Open Daybook to see it."), summary.lines);
        assertTrue(summary.tasks.isEmpty());
    }

    @Test
    public void theRefreshReadsTheAgendaFromCalendarData() {
        long day = thursday();
        String ics = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Dentist\r\nLOCATION:Pinewood\r\nDTSTART:20261105T110000Z\r\nDTEND:20261105T120000Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:b\r\nSUMMARY:Gone\r\nSTATUS:CANCELLED\r\nDTSTART:20261105T130000Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:c\r\nSUMMARY:Secret\r\nX-DAYBOOK-HIDDEN:TRUE\r\nLOCATION:Somewhere\r\nDTSTART;VALUE=DATE:20261106\r\nDTEND;VALUE=DATE:20261107\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:d\r\nSUMMARY:Far\r\nDTSTART:20261130T110000Z\r\nEND:VEVENT\r\n"
            + "END:VCALENDAR\r\n";
        List<AgendaStore.Item> out = new ArrayList<>();
        ReminderSyncWorker.collectAgendaEvents("cal", "#123456", ics, day, day + AgendaStore.DAYS * DAY, "(No title)", "Busy", out);
        assertEquals(2, out.size());
        assertEquals("Dentist", out.get(0).title);
        assertEquals("Pinewood", out.get(0).place);
        assertEquals("#123456", out.get(0).color);
        assertEquals("Busy", out.get(1).title);
        assertEquals("", out.get(1).place);
        assertTrue(out.get(1).allDay);

        String tasks = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Weight\r\nDUE;VALUE=DATE:20261103\r\nEND:VTODO\r\n"
            + "BEGIN:VTODO\r\nUID:t2\r\nSUMMARY:Done\r\nSTATUS:COMPLETED\r\nDUE;VALUE=DATE:20261105\r\nEND:VTODO\r\n"
            + "BEGIN:VTODO\r\nUID:t3\r\nSUMMARY:Undated\r\nEND:VTODO\r\n"
            + "END:VCALENDAR\r\n";
        List<AgendaStore.Item> todo = new ArrayList<>();
        ReminderSyncWorker.collectAgendaTasks("tasks", "", tasks, day + AgendaStore.DAYS * DAY, "(No title)", todo);
        assertEquals(1, todo.size());
        assertEquals("Weight", todo.get(0).title);
        assertTrue(todo.get(0).task);
    }

    @Test
    public void widgetRowsGroupByDayAndSkipWhatIsOver() {
        long day = thursday();
        long now = day + 14 * HOUR;
        List<AgendaStore.Item> items = new ArrayList<>(Arrays.asList(
            task("Pay rent", day - DAY, true),
            event("Breakfast", day + 8 * HOUR, day + 9 * HOUR),
            event("Dinner", day + 19 * HOUR, day + 20 * HOUR),
            allDay("Trip", day + 2 * DAY),
            event("Saturday lunch", day + 2 * DAY + 12 * HOUR, day + 2 * DAY + 13 * HOUR)));
        AgendaStore.sort(items);
        AgendaWidgetService.Words words = new AgendaWidgetService.Words() {
            @Override
            public String time(long millis) {
                return HOURS.time(millis);
            }

            @Override
            public String day(long dayStart, int index) {
                return "D" + index;
            }
        };
        List<AgendaWidgetService.Row> rows = AgendaWidgetService.rows(items, now, words);
        List<String> shown = new ArrayList<>();
        for (AgendaWidgetService.Row r : rows) shown.add(r.isHeading() ? r.heading : r.time + " " + r.title);
        assertEquals(Arrays.asList("D0", "Overdue Pay rent", "19:00 Dinner", "D2", "All day Trip", "12:00 Saturday lunch"), shown);
        assertTrue(rows.get(1).overdue);
    }

    /** On a small, near-square screen a widget of three rows is about 100 dp high: the full header and "Today" left no room for an event. */
    @Test
    public void aLowWidgetStartsWithItsFirstItem() {
        AgendaWidgetService.Row today = AgendaWidgetService.Row.heading("Today");
        AgendaWidgetService.Row tomorrow = AgendaWidgetService.Row.heading("Tomorrow");
        AgendaWidgetService.Row dinner = AgendaWidgetService.Row.item("19:00", "Dinner", "", false, false);
        // One item is one row, not "nothing planned".
        assertEquals(Collections.singletonList(dinner), AgendaWidgetService.shown(Arrays.asList(today, dinner), true));
        assertEquals(Arrays.asList(today, dinner), AgendaWidgetService.shown(Arrays.asList(today, dinner), false));
        // Nothing today: the other day keeps its heading.
        assertEquals(Arrays.asList(tomorrow, dinner), AgendaWidgetService.shown(Arrays.asList(today, tomorrow, dinner), true));
        assertTrue(AgendaWidgetService.shown(Collections.singletonList(today), true).isEmpty());
        assertTrue(AgendaWidgetService.shown(Collections.singletonList(today), false).isEmpty());

        assertTrue(AgendaWidgetProvider.low(101));
        assertTrue(!AgendaWidgetProvider.low(AgendaWidgetProvider.LOW_DP));
        // A launcher that does not tell the height gets the widget as it was.
        assertTrue(!AgendaWidgetProvider.low(0));
    }

    @Test
    public void aWidgetShowsItsDaysCalendarsTasksAndPlaces() {
        long day = thursday();
        long now = day + 7 * HOUR;
        List<AgendaStore.Item> items = new ArrayList<>(Arrays.asList(
            task("Pay rent", day + 10 * HOUR, false),
            new AgendaStore.Item("Dentist", day + 9 * HOUR, day + 10 * HOUR, false, false, "#9c4219", "Main St 4", "cal"),
            new AgendaStore.Item("Gym", day + 18 * HOUR, day + 19 * HOUR, false, false, "#123456", "Gym", "other"),
            event("Next week", day + 9 * DAY + 9 * HOUR, day + 9 * DAY + 10 * HOUR)));
        AgendaStore.sort(items);
        AgendaWidgetService.Words words = new AgendaWidgetService.Words() {
            @Override
            public String time(long millis) {
                return HOURS.time(millis);
            }

            @Override
            public String day(long dayStart, int index) {
                return "D" + index;
            }
        };
        // Today only, one calendar, no tasks, with places.
        WidgetOptions narrow = new WidgetOptions(1, false, true, new java.util.HashSet<>(Arrays.asList("cal", "tasks")), WidgetOptions.LOOK_DARK, 60, WidgetOptions.ADD_TASK);
        List<AgendaWidgetService.Row> rows = AgendaWidgetService.rows(items, now, words, narrow);
        List<String> shown = new ArrayList<>();
        for (AgendaWidgetService.Row r : rows) shown.add(r.isHeading() ? r.heading : r.time + " " + r.title + " @" + r.place);
        assertEquals(Arrays.asList("D0", "9:00 Dentist @Main St 4"), shown);
        assertEquals(day, rows.get(1).day);

        // Two weeks reach the event next week; the default (a week) does not, nor shows places.
        WidgetOptions wide = new WidgetOptions(15, true, false, null, WidgetOptions.LOOK_SYSTEM, 100, WidgetOptions.ADD_EVENT);
        assertEquals("Next week", AgendaWidgetService.rows(items, now, words, wide).get(AgendaWidgetService.rows(items, now, words, wide).size() - 1).title);
        List<AgendaWidgetService.Row> week = AgendaWidgetService.rows(items, now, words);
        for (AgendaWidgetService.Row r : week) {
            assertTrue(r.isHeading() || !"Next week".equals(r.title));
            assertTrue(r.isHeading() || r.place.isEmpty());
        }
    }

    @Test
    public void widgetOptionsAreKeptAndCheckedWhenRead() throws Exception {
        WidgetOptions o = new WidgetOptions(3, false, true, new java.util.HashSet<>(Arrays.asList("a")), WidgetOptions.LOOK_LIGHT, 35, WidgetOptions.ADD_NONE);
        WidgetOptions back = WidgetOptions.fromJson(new org.json.JSONObject(o.toJson().toString()));
        assertEquals(3, back.days);
        assertEquals(false, back.tasks);
        assertEquals(true, back.places);
        assertTrue(back.shows("a"));
        assertEquals(false, back.shows("b"));
        assertEquals(WidgetOptions.LOOK_LIGHT, back.look);
        assertEquals(35, back.opacity);
        assertEquals(WidgetOptions.ADD_NONE, back.add);
        WidgetOptions odd = WidgetOptions.fromJson(new org.json.JSONObject("{\"days\":99,\"look\":\"neon\",\"opacity\":-5,\"add\":\"rocket\"}"));
        assertEquals(AgendaStore.DAYS, odd.days);
        assertEquals(15, new WidgetOptions(14, true, false, null, WidgetOptions.LOOK_SYSTEM, 100, WidgetOptions.ADD_EVENT).days);
        assertEquals(15, WidgetOptions.DAY_CHOICES[WidgetOptions.DAY_CHOICES.length - 1]);
        assertEquals(WidgetOptions.LOOK_SYSTEM, odd.look);
        assertEquals(0, odd.opacity);
        assertEquals(WidgetOptions.ADD_EVENT, odd.add);
        assertTrue(odd.shows("anything"));
    }

    @Test
    public void colorsAreReadAsTheAppWritesThem() {
        assertEquals(0xFF9C4219, AgendaWidgetService.parseColor("#9c4219", 0));
        assertEquals(0xFFAABBCC, AgendaWidgetService.parseColor("#abc", 0));
        assertEquals(0xFF112233, AgendaWidgetService.parseColor("#112233ff", 0));
        assertEquals(7, AgendaWidgetService.parseColor("red", 7));
        assertEquals(7, AgendaWidgetService.parseColor(null, 7));
    }

    @Test
    public void summaryNormalizesFloatingTasksAcrossTimeZones() {
        TimeZone ny = TimeZone.getTimeZone("America/New_York");
        TimeZone berlin = TimeZone.getTimeZone("Europe/Berlin");
        TimeZone.setDefault(ny);
        Calendar nyCal = Calendar.getInstance(ny);
        nyCal.clear();
        nyCal.set(2026, Calendar.NOVEMBER, 5, 9, 0, 0);
        long nyNineAm = nyCal.getTimeInMillis();
        AgendaStore.Item floating = new AgendaStore.Item("Morning task", nyNineAm, nyNineAm, false, true, "", "", "tasks", "t-float", true);

        TimeZone.setDefault(berlin);
        Calendar berlinDay = Calendar.getInstance(berlin);
        berlinDay.clear();
        berlinDay.set(2026, Calendar.NOVEMBER, 5, 0, 0, 0);
        long dayStart = berlinDay.getTimeInMillis();
        long dayEnd = ReminderSyncWorker.addDays(dayStart, 1);
        long expectedBerlinNineAm = ReminderStore.inZone(nyNineAm, true, "America/New_York", berlin);
        final long[] formattedMillis = {-1L};
        MorningSummary.Content content = MorningSummary.build(Collections.singletonList(floating), dayStart, dayEnd, millis -> {
            formattedMillis[0] = millis;
            return "9:00";
        });
        assertEquals("Today: 1 task", content.title);
        assertEquals(1, content.tasks.size());
        assertEquals("Due 9:00", content.tasks.get(0).when);
        assertEquals(expectedBerlinNineAm, formattedMillis[0]);
    }

    @Test
    public void readOnlyCalDavTasksAreNotCompletableInAgenda() {
        long day = thursday();
        String tasks = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VTODO\r\nUID:ro-1\r\nSUMMARY:Shared task\r\nDUE;VALUE=DATE:20261105\r\nEND:VTODO\r\n"
            + "END:VCALENDAR\r\n";
        List<AgendaStore.Item> out = new ArrayList<>();
        ReminderSyncWorker.collectAgendaTasks("ro-cal", "", tasks, day + AgendaStore.DAYS * DAY, "(No title)", true, out);
        assertEquals(1, out.size());
        assertEquals("", out.get(0).uid);
        assertEquals(false, out.get(0).completable());
    }
}
