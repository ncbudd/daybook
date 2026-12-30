package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

import org.ncbudd.daybook.vault.MemoryValues;
import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.TestKeys;

/** Daybook: the background refresh does not download a calendar that is as it was, and does after anything that could make a difference. */
public class UnchangedCalendarTest {
    private static final long DAY = 86400000L;
    private static final long HORIZON = 45 * DAY;
    private static final String WORK = "acct|https://dav.example.org/work/";
    private static final String ICS = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e\r\nSUMMARY:Call\r\nDTSTART:20261012T070000Z\r\n"
        + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    private final ReminderStore store = TestStores.store(new MemoryValues(), new SecretVault(new MemoryValues(), new TestKeys()));
    private final MemoryValues kept = new MemoryValues();
    private final List<String> errors = new ArrayList<>();
    /** AgendaStore.wholeSince: what the agenda says of itself. */
    private final Map<String, Long> agendaWhole = new HashMap<>();
    /** Ten in the morning of a day before the event. */
    private long now = ReminderSyncWorker.startOfDay(1790812800000L) + 10 * 3600_000L;
    private int asked;
    private int downloads;
    private String state = "ctag-1\nsync-1";
    private String ics = ICS;
    private IOException offline;
    private boolean failing;
    private JSONObject calendar = calendar();

    private static JSONObject calendar() {
        try {
            return new JSONObject().put("key", WORK).put("name", "Work").put("url", "https://dav.example.org/work/").put("username", "user.one")
                .put("password", "secret-pass").put("color", "#9c4219").put("components", new JSONArray().put("VEVENT"));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private RefreshMarks marks(long version) {
        return new RefreshMarks(kept, version, key -> agendaWhole.getOrDefault(key, 0L));
    }

    private final ReminderSyncWorker.CalendarSource server = new ReminderSyncWorker.CalendarSource() {
        @Override
        public String state(String url) throws IOException {
            asked++;
            if (offline != null) throw offline;
            return state;
        }

        @Override
        public List<String> events(String url, long from, long to) throws IOException {
            downloads++;
            if (failing) throw new IOException("HTTP 500");
            return Collections.singletonList(ics);
        }

        @Override
        public List<String> tasks(String url) {
            return Collections.emptyList();
        }
    };

    /** One run of the worker, as doWork does it: the agenda is written after the downloads, then the marks are kept. Returns the downloads it took. */
    private int run(RefreshMarks marks, boolean remindersOn, boolean agendaWritten) {
        int before = downloads;
        Map<String, List<AgendaStore.Item>> agenda = new HashMap<>();
        Map<String, ReminderSyncWorker.StandingFindings> standing = new HashMap<>();
        ReminderSyncWorker.refreshCalDav(remindersOn ? store : null, new JSONArray().put(calendar), (user, password) -> server, now, HORIZON, "", "Hidden event", "failed",
            () -> false, errors, new ArrayList<>(), agenda, standing, ReminderSyncWorker.LEAVE_NOW_DEFAULT, marks);
        if (agendaWritten) {
            Map<String, Set<String>> waiting = new HashMap<>();
            for (Map.Entry<String, ReminderSyncWorker.StandingFindings> e : standing.entrySet()) waiting.put(e.getKey(), e.getValue().waiting);
            Map<String, Long> next = AgendaStore.whole(agendaWhole, agenda.keySet(), waiting, now, false);
            agendaWhole.clear();
            agendaWhole.putAll(next);
        }
        marks.commit();
        now += 30 * 60_000L;
        return downloads - before;
    }

    private int run() {
        return run(marks(100), true, true);
    }

    @Test
    public void isAskedAboutAndLeftAlone() throws Exception {
        assertEquals(1, run());
        Map<String, ReminderStore.ReminderSet> sets = store.getSets();
        assertEquals(1, sets.get(WORK).items.size());
        assertEquals(0, run());
        assertEquals(0, run());
        assertEquals(3, asked);
        assertEquals(sets.get(WORK), store.getSets().get(WORK));
        // Nothing of the server, the account or the state in the plain preferences.
        String file = kept.getString("marks");
        for (String secret : new String[] {"ctag-1", "sync-1", "example.org", "user.one", "secret-pass", "Work"}) assertFalse(secret, file.contains(secret));
    }

    @Test
    public void isDownloadedAfterAChangeOnTheServerOrInTheSettings() throws Exception {
        run();
        state = "ctag-2\nsync-2";
        assertEquals(1, run());
        assertEquals(0, run());
        calendar.put("color", "#1155aa");
        assertEquals(1, run());
        // Reminders switched off, and on again: other results each time.
        assertEquals(1, run(marks(100), false, true));
        assertEquals(1, run());
        // An update of the app may read the same events otherwise.
        assertEquals(1, run(marks(101), true, true));
        assertEquals(0, run(marks(101), true, true));
        // Another password reads the same calendar.
        calendar.put("password", "other");
        assertEquals(0, run(marks(101), true, true));
    }

    @Test
    public void isDownloadedOnceADayAndInAnotherZone() {
        TimeZone zone = TimeZone.getDefault();
        run();
        now += DAY;
        assertEquals(1, run());
        assertEquals(0, run());
        try {
            // Same midnight, other rules.
            TimeZone.setDefault(TimeZone.getTimeZone("Pacific/Kiritimati"));
            assertEquals(1, run());
        } finally {
            TimeZone.setDefault(zone);
        }
    }

    @Test
    public void isDownloadedAfterTheAppWroteItsReminders() throws Exception {
        run();
        List<Reminder> same = store.getSets().get(WORK).items;
        store.replaceAllSets(Collections.singletonMap(WORK, same), "app");
        assertEquals(1, run());
        assertEquals(0, run());
        // Or handed over its reminders without it.
        store.replaceAllSets(Collections.emptyMap(), "app");
        assertEquals(1, run());
    }

    @Test
    public void isDownloadedWhenThePhoneNoLongerHoldsWhatItDid() throws Exception {
        run();
        // The agenda was changed by the app, or by a Done that may never go through.
        agendaWhole.remove(WORK);
        assertEquals(1, run());
        assertEquals(0, run());
        // The agenda could not be written: refused, or the process ended before it.
        state = "ctag-2\nsync-2";
        assertEquals(1, run(marks(100), true, false));
        assertEquals(1, run());
        assertEquals(0, run());
        // All reminders lost (a key store that was reset).
        ReminderStore empty = TestStores.store(new MemoryValues(), new SecretVault(new MemoryValues(), new TestKeys()));
        ReminderSyncWorker.refreshCalDav(empty, new JSONArray().put(calendar), (user, password) -> server, now, HORIZON, "", "Hidden event", "failed",
            () -> false, errors, new ArrayList<>(), new HashMap<>(), new HashMap<>(), ReminderSyncWorker.LEAVE_NOW_DEFAULT, marks(100));
        assertEquals(1, empty.getSets().get(WORK).items.size());
    }

    @Test
    public void isNotRememberedUntilTheRunIsDone() {
        RefreshMarks stopped = marks(100);
        ReminderSyncWorker.refreshCalDav(store, new JSONArray().put(calendar), (user, password) -> server, now, HORIZON, "", "", "failed",
            () -> false, errors, new ArrayList<>(), null, null, ReminderSyncWorker.LEAVE_NOW_DEFAULT, stopped);
        assertEquals(null, kept.getString("marks"));
        assertEquals(1, run());
    }

    @Test
    public void isNotRememberedByALaterStepWhenTheRunDidNotFinishItsOwn() {
        RefreshMarks marks = marks(100);
        marks.stage(RefreshMarks.REMINDERS, WORK, "f", "1", 1);
        marks.discard();
        // The copy in the phone's calendar comes after the reminders and remembers its own.
        marks.stage(RefreshMarks.PHONE_CALENDAR, WORK, "f", "1", 1);
        marks.commit();
        assertFalse(marks(100).unchanged(RefreshMarks.REMINDERS, WORK, "f", "1"));
        assertTrue(marks(100).unchanged(RefreshMarks.PHONE_CALENDAR, WORK, "f", "1"));
    }

    @Test
    public void isDownloadedAfterTheClockWasSetBack() throws Exception {
        run();
        JSONObject all = new JSONObject(kept.getString("marks"));
        JSONObject mark = all.getJSONObject(all.keys().next());
        // Downloaded at what is now an hour from now: reminders of that hour were left out as past.
        mark.put("at", System.currentTimeMillis() + 3600_000L);
        kept.putString("marks", all.toString());
        assertEquals(1, run());
        assertEquals(0, run());
    }

    @Test
    public void withChangesNotSentYetIsDownloadedEveryTime() throws Exception {
        run();
        // The flag is an old one (a page that is gone): it does not keep the calendar from being refreshed.
        calendar.put("pending", true).put("pendingSince", now - 3600_000L).put("waiting", new JSONArray().put("e"));
        int before = asked;
        assertEquals(1, run());
        assertEquals(1, run());
        assertEquals(before, asked);
        // Sent: once more, then left alone again.
        calendar.remove("pending");
        calendar.remove("pendingSince");
        calendar.remove("waiting");
        assertEquals(1, run());
        assertEquals(0, run());
    }

    @Test
    public void ofAServerThatDoesNotSayIsDownloadedEveryTime() {
        state = null;
        assertEquals(1, run());
        assertEquals(1, run());
        assertTrue(errors.isEmpty());
    }

    @Test
    public void thatTheServerDidNotExpandIsNotRemembered() {
        ics = ICS.replace("SUMMARY", "RRULE:FREQ=WEEKLY\r\nSUMMARY");
        assertEquals(1, run());
        assertEquals(1, run());
    }

    @Test
    public void aServerOutOfReachFailsOnceAndCostsNoDownloadLater() {
        run();
        offline = new UnknownHostException("dav.example.org");
        assertEquals(0, run());
        assertEquals(1, errors.size());
        offline = null;
        assertEquals(0, run());
        // A download that fails is not taken for one that worked.
        state = "ctag-2\nsync-2";
        failing = true;
        assertEquals(1, run());
        failing = false;
        assertEquals(1, run());
        assertEquals(0, run());
    }

    @Test
    public void oneAnswerServesTheRemindersAndTheCopyInThePhonesCalendar() throws Exception {
        ReminderSyncWorker.CalendarSources once = ReminderSyncWorker.cacheState((user, password) -> server);
        assertEquals(state, once.open("one", "p").state("https://dav.example.org/work/"));
        String first = state;
        state = "changed meanwhile";
        assertEquals(first, once.open("one", "p").state("https://dav.example.org/work/"));
        assertEquals(1, asked);
        once.open("two", "p").state("https://dav.example.org/work/");
        assertEquals(2, asked);
        // A failure is not an answer.
        offline = new UnknownHostException("dav.example.org");
        for (int i = 0; i < 2; i++) {
            try {
                once.open("one", "p").state("https://dav.example.org/home/");
                fail("No answer taken for one");
            } catch (UnknownHostException expected) {
            }
        }
        assertEquals(4, asked);
    }

    @Test
    public void theCopyInThePhonesCalendarIsRememberedApart() {
        RefreshMarks marks = marks(100);
        String of = marks.fingerprint(state, 0, calendar, "Hidden event");
        assertNotEquals(of, marks.fingerprint(state, 0, calendar, "Private"));
        marks.stage(RefreshMarks.PHONE_CALENDAR, WORK, of, "7", 42);
        marks.commit();
        RefreshMarks later = marks(100);
        assertTrue(later.unchanged(RefreshMarks.PHONE_CALENDAR, WORK, of, "7"));
        assertEquals(42, later.count(RefreshMarks.PHONE_CALENDAR, WORK));
        // Made anew by Android, taken away by someone, or the reminders' mark: not the same.
        assertFalse(later.unchanged(RefreshMarks.PHONE_CALENDAR, WORK, of, "8"));
        assertFalse(later.unchanged(RefreshMarks.PHONE_CALENDAR, WORK, of, null));
        assertFalse(later.unchanged(RefreshMarks.REMINDERS, WORK, of, "7"));
        later.forget(RefreshMarks.PHONE_CALENDAR, WORK);
        assertFalse(marks(100).unchanged(RefreshMarks.PHONE_CALENDAR, WORK, of, "7"));
    }

    @Test
    public void theAgendaSaysWhoseItemsItHoldsWhole() {
        Map<String, Long> was = new HashMap<>();
        was.put("home", 5L);
        was.put("work", 5L);
        Map<String, Set<String>> waiting = Collections.singletonMap("work", Collections.singleton("e"));
        Set<String> fresh = new java.util.HashSet<>(Arrays.asList("work", "club"));
        Map<String, Long> next = AgendaStore.whole(was, fresh, waiting, 9, false);
        assertEquals(Long.valueOf(5), next.get("home"));
        assertEquals(Long.valueOf(9), next.get("club"));
        // Part of it is the app's; and a list cut at its longest holds nothing whole.
        assertFalse(next.containsKey("work"));
        assertTrue(AgendaStore.whole(was, fresh, waiting, 9, true).isEmpty());
    }

    @Test
    public void aCalendarOnThePhoneIsWrittenOnlyWhenItDiffers() {
        assertTrue(new PhoneCalendarMirror.OwnCalendar(7, "Work", 0xFF9C4219, 200, 1, 1).is("Work", 0xFF9C4219));
        assertFalse(new PhoneCalendarMirror.OwnCalendar(7, "Home", 0xFF9C4219, 200, 1, 1).is("Work", 0xFF9C4219));
        assertFalse(new PhoneCalendarMirror.OwnCalendar(7, null, 0xFF9C4219, 200, 1, 1).is("Work", 0xFF9C4219));
        assertFalse(new PhoneCalendarMirror.OwnCalendar(7, "Work", 0xFF112233, 200, 1, 1).is("Work", 0xFF9C4219));
        assertFalse(new PhoneCalendarMirror.OwnCalendar(7, "Work", 0xFF9C4219, 700, 1, 1).is("Work", 0xFF9C4219));
        assertFalse(new PhoneCalendarMirror.OwnCalendar(7, "Work", 0xFF9C4219, 200, 0, 1).is("Work", 0xFF9C4219));
        assertFalse(new PhoneCalendarMirror.OwnCalendar(7, "Work", 0xFF9C4219, 200, 1, 0).is("Work", 0xFF9C4219));
    }
}
