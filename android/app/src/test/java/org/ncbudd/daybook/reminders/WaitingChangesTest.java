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
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

import org.ncbudd.daybook.vault.MemoryValues;
import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.TestKeys;

/**
 * The app and the background refresh write the same reminders in turn: what was shown or dismissed under
 * the one's key stays so under the other's, and what the app has not sent yet is not undone by the server's copy.
 */
public class WaitingChangesTest {
    private static final long HOUR = 3600_000L;

    private final ReminderStore store = new ReminderStore(new MemoryValues(), new SecretVault(new MemoryValues(), new TestKeys()));
    private final long now = System.currentTimeMillis();
    private final long start = now + 2 * HOUR;

    private Reminder app(String uid, long minutes) {
        return new Reminder(uid + ".ics|" + start + "|" + minutes, start - minutes * 60000, "App " + uid, "", false, start, false, true, false, uid, "cal");
    }

    private Reminder worker(String uid, long minutes) {
        return new Reminder("cal|" + uid + "|" + start + "|" + -minutes * 60000, start - minutes * 60000, "Server " + uid, "", false, start, false, true, false, uid, "cal");
    }

    private void appWrites(Reminder... items) throws Exception {
        store.replaceAllSets(Collections.singletonMap("cal", Arrays.asList(items)), "app");
    }

    private static List<String> titles(List<Reminder> list) {
        List<String> out = new ArrayList<>();
        for (Reminder r : list) out.add(r.title);
        Collections.sort(out);
        return out;
    }

    @Test
    public void whatWasDismissedUnderTheAppsKeysStaysQuietUnderTheWorkers() throws Exception {
        appWrites(app("e", 60), app("e", 10), app("other", 10));
        store.markItemFired(app("e", 60).key, "e", "cal", start, now);
        store.replaceSet("cal", Arrays.asList(worker("e", 60), worker("e", 10), worker("other", 10)), "worker");
        assertEquals(Collections.singletonList("Server other"), titles(store.nextUnfired(now, 10)));
        // And back again when the app starts.
        appWrites(app("e", 60), app("e", 10), app("other", 10));
        assertEquals(Collections.singletonList("App other"), titles(store.nextUnfired(now, 10)));
    }

    @Test
    public void aTaskOpenedAgainAfterDoneRemindsAgain() throws Exception {
        appWrites(app("task", 60), app("task", 10), app("dismissed", 10));
        store.markItemFired(app("task", 60).key, "task", "cal", start, now);
        store.markItemFired(app("dismissed", 60).key, "dismissed", "cal", start, now);
        assertTrue(store.nextUnfired(now, 10).isEmpty());
        // Done on the notification: the refresh finds it done on the server, then the app does.
        store.replaceSet("cal", Collections.singletonList(worker("dismissed", 10)), "worker");
        appWrites(app("dismissed", 10));
        // It was a slip: the task is opened again, and its reminders are still to come.
        appWrites(app("task", 60), app("task", 10), app("dismissed", 10));
        assertEquals(Arrays.asList("App task", "App task"), titles(store.nextUnfired(now, 10)));
    }

    @Test
    public void aSnoozedCopyAlreadyDealtWithStaysQuietWhateverTheAppWrites() throws Exception {
        store.addExtra(app("task", 60).snoozed("task|snooze1", now + HOUR));
        store.markItemFired("task|snooze1", "task", "cal", start, now);
        appWrites(app("other", 10));
        assertEquals(Collections.singletonList("App other"), titles(store.nextUnfired(now, 10)));
        // Reminders switched off and on again bring nothing back that was dismissed.
        appWrites(app("e", 10));
        store.markItemFired(app("e", 10).key, "e", "cal", start, now);
        store.setEnabled(false);
        appWrites();
        store.setEnabled(true);
        appWrites(app("e", 10));
        assertTrue(store.nextUnfired(now, 10).isEmpty());
    }

    @Test
    public void aReminderShownUnderOneKeyIsNotShownUnderTheOther() throws Exception {
        store.markFired(app("e", 60));
        assertTrue(store.wasFired(worker("e", 60), now));
        assertFalse(store.wasFired(worker("e", 10), now));
        // A moved event reminds again.
        Reminder moved = new Reminder("cal|e|x|0", start - HOUR, "", "", false, start + HOUR, false, true, false, "e", "cal");
        assertFalse(store.wasFired(moved, now));
    }

    @Test
    public void itemsWithUnsentChangesKeepWhatTheAppSet() throws Exception {
        appWrites(app("new", 30), app("sent", 30));
        Set<String> waiting = new HashSet<>(Arrays.asList("new", "deleted"));
        // The server has never heard of "new", and still has "deleted".
        assertTrue(store.replaceSet("cal", Arrays.asList(worker("sent", 30), worker("deleted", 30)), "worker", waiting, Long.MAX_VALUE));
        assertEquals(Arrays.asList("App new", "Server sent"), titles(store.getSets().get("cal").items));
        // The next run finds them in the worker's own set.
        assertTrue(store.replaceSet("cal", Collections.singletonList(worker("sent", 30)), "worker", waiting, Long.MAX_VALUE));
        assertEquals(Arrays.asList("App new", "Server sent"), titles(store.getSets().get("cal").items));
        // Sent: the server's word counts again.
        assertTrue(store.replaceSet("cal", Collections.singletonList(worker("new", 30)), "worker"  , Collections.emptySet(), Long.MAX_VALUE));
        assertEquals(Collections.singletonList("Server new"), titles(store.getSets().get("cal").items));
    }

    @Test
    public void aDownloadOlderThanWhatTheAppWroteIsLeftOut() throws Exception {
        appWrites(app("e", 30));
        assertFalse(store.replaceSet("cal", Collections.emptyList(), "worker", Collections.emptySet(), now - 60000));
        assertEquals(1, store.getSets().get("cal").items.size());
        assertTrue(store.replaceSet("cal", Collections.emptyList(), "worker", Collections.emptySet(), System.currentTimeMillis() + 1));
        assertEquals(0, store.getSets().get("cal").items.size());
    }

    @Test
    public void aCalendarRemovedDuringARefreshDoesNotComeBack() throws Exception {
        appWrites(app("e", 30));
        long since = System.currentTimeMillis();
        Thread.sleep(2);
        // The account is removed while the refresh, begun with it, is still downloading.
        store.replaceAllSets(Collections.emptyMap(), "app");
        assertFalse(store.replaceSet("cal", Collections.singletonList(worker("e", 30)), "worker", Collections.emptySet(), since));
        assertTrue(store.nextUnfired(now, 10).isEmpty());
        // A calendar the app has not handed over yet, in a refresh begun since, is taken.
        assertTrue(store.replaceSet("cal", Collections.singletonList(worker("e", 30)), "worker", Collections.emptySet(), System.currentTimeMillis() + 1));
        assertEquals(1, store.nextUnfired(now, 10).size());
    }

    @Test
    public void aSummaryChangedDuringARefreshKeepsItsNewTime() throws Exception {
        JSONObject config = new JSONObject().put("summary", new JSONObject().put("enabled", true).put("minutes", 420));
        long since = System.currentTimeMillis();
        Thread.sleep(2);
        // Set from 7:00 to 9:30 while the refresh is under way.
        List<Reminder> later = MorningSummary.reminders(true, 570, now);
        store.replaceAllSets(Collections.singletonMap(MorningSummary.SET, later), "app");
        ReminderSyncWorker.refreshSummary(store, config, now, since);
        assertEquals(later.get(0).at, store.getSets().get(MorningSummary.SET).items.get(0).at);
        // Turned off: none come back.
        store.replaceAllSets(Collections.singletonMap(MorningSummary.SET, Collections.emptyList()), "app");
        ReminderSyncWorker.refreshSummary(store, config, now, since);
        assertTrue(store.getSets().get(MorningSummary.SET).items.isEmpty());
        // The next refresh adds the days to come.
        ReminderSyncWorker.refreshSummary(store, config, now, System.currentTimeMillis() + 1);
        assertFalse(store.getSets().get(MorningSummary.SET).items.isEmpty());
    }

    @Test
    public void theRefreshReadsTheWaitingItemsFromTheConfiguration() throws Exception {
        appWrites(app("new", 30));
        JSONObject cal = new JSONObject().put("key", "cal").put("name", "cal").put("url", "https://dav.example.org/cal/").put("components", new JSONArray().put("VEVENT"))
            .put("pending", true).put("pendingSince", now - 3 * HOUR).put("waiting", new JSONArray().put("new"));
        ReminderSyncWorker.CalendarSource empty = new ReminderSyncWorker.CalendarSource() {
            @Override
            public List<String> events(String url, long from, long to) {
                return Collections.emptyList();
            }

            @Override
            public List<String> tasks(String url) {
                return Collections.emptyList();
            }
        };
        Thread.sleep(2);
        Map<String, ReminderSyncWorker.StandingFindings> standing = new HashMap<>();
        assertEquals(1, ReminderSyncWorker.refreshCalDav(store, new JSONArray().put(cal), (u, p) -> empty, now, 45 * 24 * HOUR, "", "", "", () -> false,
            new ArrayList<>(), new ArrayList<>(), new HashMap<>(), standing));
        assertEquals(Collections.singletonList("App new"), titles(store.getSets().get("cal").items));
        // Nor is its notification taken for that of a deleted event.
        StandingStore.Record shown = new StandingStore.Record(app("new", 30), now, "");
        assertFalse(ReminderSyncWorker.dealtWith(standing, shown));
        standing.get("cal").waiting.clear();
        assertTrue(ReminderSyncWorker.dealtWith(standing, shown));
    }

    @Test
    public void aDownloadTheAppOvertookSaysNothingAboutNotifications() throws Exception {
        JSONObject cal = new JSONObject().put("key", "cal").put("name", "cal").put("url", "https://dav.example.org/cal/").put("components", new JSONArray().put("VEVENT"));
        ReminderSyncWorker.CalendarSource overtaken = new ReminderSyncWorker.CalendarSource() {
            @Override
            public List<String> events(String url, long from, long to) {
                // The user makes the event while the older list is on its way.
                try {
                    Thread.sleep(5);
                    appWrites(app("new", 30));
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
                return Collections.emptyList();
            }

            @Override
            public List<String> tasks(String url) {
                return Collections.emptyList();
            }
        };
        Map<String, ReminderSyncWorker.StandingFindings> standing = new HashMap<>();
        Map<String, List<AgendaStore.Item>> agenda = new HashMap<>();
        ReminderSyncWorker.refreshCalDav(store, new JSONArray().put(cal), (u, p) -> overtaken, now, 45 * 24 * HOUR, "", "", "", () -> false,
            new ArrayList<>(), new ArrayList<>(), agenda, standing);
        assertEquals(Collections.singletonList("App new"), titles(store.getSets().get("cal").items));
        assertTrue(standing.isEmpty());
        assertTrue(agenda.isEmpty());
    }

    @Test
    public void aTaskWithUnsentChangesIsFinishedByTheApp() throws Exception {
        // Made or given another date without a network: the server knows no such task (or another due time), and
        // asked to complete it answers that there is nothing to do. The Done would be lost.
        JSONObject cal = new JSONObject().put("key", "cal").put("url", "https://dav.example.org/cal/").put("waiting", new JSONArray().put("new"));
        assertTrue(TaskDoneWorker.leftToTheApp(cal, "new"));
        assertFalse(TaskDoneWorker.leftToTheApp(cal, "sent"));
        assertTrue(TaskDoneWorker.leftToTheApp(new JSONObject().put("key", "local"), "sent"));
        assertTrue(TaskDoneWorker.leftToTheApp(null, "sent"));
    }

    @Test
    public void anAppThatKnowsLessKeepsWhatTheRefreshBrought() throws Exception {
        // Made on another device, read by the background refresh; then the app is opened without a network.
        store.replaceSet("cal", Arrays.asList(worker("elsewhere", 30), worker("moved", 30)), "worker");
        Map<String, AppCopy> hourOld = AppCopy.parse(new JSONObject("{\"cal\":{\"at\":" + (now - HOUR) + ",\"changed\":[\"moved\",\"made\",\"deleted\"]}}"));
        Map<String, List<Reminder>> push = Collections.singletonMap("cal", Arrays.asList(app("moved", 60), app("made", 30), app("goneElsewhere", 30)));
        assertTrue(store.replaceAllSets(push, "app", hourOld));
        assertEquals(Arrays.asList("App made", "App moved", "Server elsewhere"), titles(store.nextUnfired(now, 10)));
        // And the next time, though the app has written the set in between.
        assertTrue(store.replaceAllSets(push, "app", hourOld));
        assertEquals(Arrays.asList("App made", "App moved", "Server elsewhere"), titles(store.nextUnfired(now, 10)));
        // Its next sync is newer than the refresh: the app has the last word on everything.
        Map<String, AppCopy> synced = Collections.singletonMap("cal", new AppCopy(System.currentTimeMillis() + 1, Collections.emptySet()));
        assertFalse(store.replaceAllSets(push, "app", synced));
        assertEquals(Arrays.asList("App goneElsewhere", "App made", "App moved"), titles(store.nextUnfired(now, 10)));
        assertFalse(store.replaceAllSets(push, "app", hourOld));
    }

    @Test
    public void aRefreshFromAClockSetForwardDoesNotShutTheAppOut() {
        AppCopy copy = new AppCopy(now - HOUR, Collections.emptySet());
        assertTrue(copy.olderThan(now, now));
        assertFalse(copy.olderThan(now - 2 * HOUR, now));
        assertFalse(copy.olderThan(0, now));
        assertFalse(copy.olderThan(now + 24 * HOUR, now));
    }

    @Test
    public void theWidgetKeepsWhatTheRefreshBroughtToo() {
        AgendaStore.Item elsewhere = new AgendaStore.Item("Elsewhere", start, start + HOUR, false, false, "", "", "cal", "elsewhere", false);
        AgendaStore.Item before = new AgendaStore.Item("Before", start, start + HOUR, false, false, "", "", "cal", "moved", false);
        AgendaStore.Item moved = new AgendaStore.Item("Moved", start + HOUR, start + 2 * HOUR, false, false, "", "", "cal", "moved", false);
        AgendaStore.Item stale = new AgendaStore.Item("Stale", start, start + HOUR, false, false, "", "", "cal", "stale", false);
        AgendaStore.Item other = new AgendaStore.Item("Other", start + 3 * HOUR, start + 4 * HOUR, false, false, "", "", "local", "other", false);
        Map<String, Long> serverAt = Collections.singletonMap("cal", now);
        Set<String> shown = new HashSet<>(Arrays.asList("cal", "local"));
        Map<String, AppCopy> copies = Collections.singletonMap("cal", new AppCopy(now - HOUR, Collections.singleton("moved")));
        Map<String, List<AgendaStore.Item>> kept = AgendaStore.newer(Arrays.asList(elsewhere, before), serverAt, shown, copies, now);
        List<AgendaStore.Item> next = AgendaStore.merged(Arrays.asList(moved, stale, other), kept, Collections.singletonMap("cal", copies.get("cal").changed));
        List<String> titles = new ArrayList<>();
        for (AgendaStore.Item i : next) titles.add(i.title);
        assertEquals(Arrays.asList("Elsewhere", "Moved", "Other"), titles);
        // A calendar hidden in the app leaves the widget all the same, and after a sync the app's items are the newer ones.
        assertTrue(AgendaStore.newer(Arrays.asList(elsewhere, before), serverAt, Collections.singleton("local"), copies, now).isEmpty());
        assertTrue(AgendaStore.newer(Arrays.asList(elsewhere, before), serverAt, shown, Collections.singletonMap("cal", new AppCopy(now + 1, Collections.emptySet())), now).isEmpty());
    }

    @Test
    public void theAgendaKnowsWhenTheAppWroteIt() {
        AgendaStore.noteAppWrite(now);
        assertTrue(AgendaStore.appWroteAfter(now - 1));
        assertFalse(AgendaStore.appWroteAfter(now));
    }

    @Test
    public void theAgendaKeepsItemsWithUnsentChanges() {
        AgendaStore.Item mine = new AgendaStore.Item("New", start, start + HOUR, false, false, "", "", "cal", "new", false);
        AgendaStore.Item old = new AgendaStore.Item("Old", start, start + HOUR, false, false, "", "", "cal", "sent", false);
        AgendaStore.Item deleted = new AgendaStore.Item("Deleted", start, start + HOUR, false, false, "", "", "cal", "deleted", false);
        AgendaStore.Item fresh = new AgendaStore.Item("Fresh", start, start + HOUR, false, false, "", "", "cal", "sent", false);
        List<AgendaStore.Item> next = AgendaStore.merged(Arrays.asList(mine, old), Collections.singletonMap("cal", Arrays.asList(fresh, deleted)),
            Collections.singletonMap("cal", new HashSet<>(Arrays.asList("new", "deleted"))));
        assertEquals(2, next.size());
        assertEquals("Fresh", next.get(0).title);
        assertEquals("New", next.get(1).title);
    }

    @Test
    public void aSnoozedReminderCanBeTakenBack() throws Exception {
        Reminder snoozed = app("e", 60).snoozed(app("e", 60).key + "|snooze" + (now + 600000), now + 600000);
        store.addExtra(snoozed);
        store.addExtra(new Reminder("test|1", now + 5000, "Test", ""));
        assertEquals(1, store.snoozed(now).size());
        store.removeExtras(Collections.singleton(snoozed.key));
        assertEquals(Collections.singletonList("Test"), titles(store.allUpcoming(now)));
    }

    @Test
    public void anAllDayEventStaysOnItsDayAfterAFlight() {
        TimeZone before = TimeZone.getDefault();
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"));
            long day = ReminderSyncWorker.startOfDay(1791788400000L);
            AgendaStore.Item item = new AgendaStore.Item("Holiday", day, ReminderSyncWorker.addDays(day, 1), true, false, "", "", "cal", "h", true);
            TimeZone.setDefault(TimeZone.getTimeZone("Europe/London"));
            long here = ReminderSyncWorker.startOfDay(item.startNow());
            assertEquals(here, item.startNow());
            long next = ReminderSyncWorker.addDays(here, 1);
            assertEquals("Today: 1 event", MorningSummary.build(Collections.singletonList(item), here, next, String::valueOf).title);
            assertEquals("Nothing on the calendar today", MorningSummary.build(Collections.singletonList(item), next, ReminderSyncWorker.addDays(here, 2), String::valueOf).title);
        } finally {
            TimeZone.setDefault(before);
        }
    }
}
