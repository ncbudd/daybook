package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

import org.ncbudd.daybook.vault.MemoryValues;
import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.TestKeys;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Daybook: persistent notifications and the item they are about: flag changes
 * stored (AND-6), later offsets kept quiet (AND-10), floating times across a
 * zone change (AND-3) and deleted events (AND-12).
 */
public class StandingItemTest {
    private static final TimeZone BERLIN = TimeZone.getTimeZone("Europe/Berlin");
    private static final TimeZone NEW_YORK = TimeZone.getTimeZone("America/New_York");
    private static final long HOUR = 3600_000L;

    private final MemoryValues prefs = new MemoryValues();
    private final SecretVault vault = new SecretVault(new MemoryValues(), new TestKeys());
    private final ReminderStore store = new ReminderStore(prefs, vault);
    private TimeZone zoneBefore;

    @Before
    public void fixZone() {
        zoneBefore = TimeZone.getDefault();
        TimeZone.setDefault(BERLIN);
    }

    @After
    public void restoreZone() {
        TimeZone.setDefault(zoneBefore);
    }

    private StandingStore standing() {
        return new StandingStore(new StandingStore.Storage() {
            @Override
            public String read() throws VaultException {
                return vault.getString("standing");
            }

            @Override
            public void write(String value) throws VaultException {
                if (value == null) vault.remove("standing");
                else vault.putString("standing", value);
            }
        });
    }

    private static Reminder task(String key, long at, long due, boolean persistent, boolean floating) {
        return new Reminder(key, at, "Pay rent", "", floating, due, false, persistent, true, "t", "cal");
    }

    @Test
    public void aPersistentFlagTurnedOnElsewhereIsStored() throws Exception {
        long due = System.currentTimeMillis() + 48 * HOUR;
        store.replaceSet("cal", Collections.singletonList(task("cal|t|" + due + "|-600000", due - 600000, due, false, false)), "worker");
        store.replaceSet("cal", Collections.singletonList(task("cal|t|" + due + "|-600000", due - 600000, due, true, false)), "worker");
        assertTrue(store.getSets().get("cal").items.get(0).persistent);
        store.replaceSet("cal", Collections.singletonList(task("cal|t|" + due + "|-600000", due - 600000, due, false, false)), "worker");
        assertFalse(store.getSets().get("cal").items.get(0).persistent);
    }

    @Test
    public void dismissingAnItemMarksAllOfItsRemindersShown() throws Exception {
        long now = System.currentTimeMillis();
        long start = now + 10 * 24 * HOUR;
        // Three offsets of one event (one a week ahead, past the three days fired marks are kept),
        // the app's copy of it under its own key, and another event.
        Reminder week = new Reminder("cal|e|" + start + "|-604800000", start - 7 * 24 * HOUR, "Bins", "", false, start, false, true, false, "e", "cal");
        Reminder day = new Reminder("cal|e|" + start + "|-86400000", start - 24 * HOUR, "Bins", "", false, start, false, true, false, "e", "cal");
        Reminder hour = new Reminder("cal|e|" + start + "|-3600000", start - HOUR, "Bins", "", false, start, false, true, false, "e", "cal");
        Reminder app = new Reminder("e.ics|" + start + "|30", start - 30 * 60000, "Bins", "", false, start, false, true, false, "e", "cal");
        Reminder other = new Reminder("cal|o|" + start + "|-3600000", start - HOUR, "Other", "", false, start, false, true, false, "o", "cal");
        Map<String, List<Reminder>> sets = new HashMap<>();
        sets.put("cal", Arrays.asList(week, day, hour, other));
        sets.put("app", Collections.singletonList(app));
        store.replaceAllSets(sets, "app");

        assertEquals(4, store.markItemFired(week.key, "e", "cal", start, now));
        assertTrue(store.wasFired(week.key) && store.wasFired(day.key) && store.wasFired(hour.key) && store.wasFired(app.key));
        assertFalse(store.wasFired(other.key));
        // Remembered past their own times, also after the fired map is pruned three days on.
        store.markFired("unrelated");
        assertTrue(store.wasFired(day.key));
        assertEquals(Collections.singletonList(other.key), keys(store.nextUnfired(now, 10)));
    }

    private static List<String> keys(List<Reminder> list) {
        List<String> out = new ArrayList<>();
        for (Reminder r : list) out.add(r.key);
        return out;
    }

    @Test
    public void aStandingNotificationPostedAgainReadsAFloatingDueInTodaysZone() throws Exception {
        TimeZone.setDefault(NEW_YORK);
        long nine = ReminderStore.sameWallClock(1791788400000L, TimeZone.getTimeZone("UTC"), NEW_YORK);
        StandingStore s = standing();
        Reminder floating = task("cal|t|" + nine + "|0", nine, nine, true, true);
        s.put(floating, 1, null);
        TimeZone.setDefault(BERLIN);
        long nineHere = ReminderStore.sameWallClock(nine, NEW_YORK, BERLIN);
        // What Done on the reposted notification carries is the time the server now reads, not the old zone's.
        assertEquals(nineHere, s.find(floating.noticeId()).reminderNow().start);
        assertEquals(floating.at, s.find(floating.noticeId()).reminderNow().at);
        // A task with a zone of its own keeps its instant.
        Reminder zoned = task("cal|z|" + nine + "|0", nine, nine, true, false);
        s.put(zoned, 1, null);
        assertEquals(nine, s.find(zoned.noticeId()).reminderNow().start);
    }

    @Test
    public void aFloatingDueTimeKeepsItsTokenAcrossAZoneChange() throws Exception {
        TimeZone.setDefault(NEW_YORK);
        long nine = ReminderStore.sameWallClock(1791788400000L, TimeZone.getTimeZone("UTC"), NEW_YORK);
        StandingStore s = standing();
        s.put(task("cal|t|" + nine + "|0", nine, nine, true, true), 1, null);
        s.put(new Reminder("cal|z|" + nine + "|0", nine, "Zoned", "", false, nine, false, true, true, "z", "cal"), 1, null);

        // Landed in Berlin: the server's floating DUE now reads as 09:00 Berlin time.
        TimeZone.setDefault(BERLIN);
        long nineHere = ReminderStore.sameWallClock(nine, NEW_YORK, BERLIN);
        ReminderSyncWorker.StandingFindings f = new ReminderSyncWorker.StandingFindings();
        f.tasksListed = true;
        f.tasksOutstanding.add(StandingStore.token("t", true, nineHere));
        f.tasksOutstanding.add(StandingStore.token("z", true, nine));
        Map<String, ReminderSyncWorker.StandingFindings> findings = new HashMap<>();
        findings.put("cal", f);
        assertTrue(s.removeWhere(r -> ReminderSyncWorker.dealtWith(findings, r)).isEmpty());
        StandingStore.Record floating = s.find(task("cal|t|" + nine + "|0", nine, nine, true, true).noticeId());
        assertEquals(nineHere, floating.currentStart());
        assertEquals("t|" + nineHere, floating.token());

        // The refresh's copy of the same task, computed here, replaces the record instead of a second one.
        List<StandingStore.Record> replaced = new ArrayList<>();
        s.put(task("cal|t|" + nineHere + "|0", nineHere, nineHere, true, true), 2, replaced);
        assertEquals(1, replaced.size());
        assertEquals(2, s.all().size());
    }

    @Test
    public void aPersistentEventDeletedOnTheServerGoes() throws Exception {
        long now = 1791788400000L;
        StandingStore s = standing();
        Reminder ahead = new Reminder("cal|gone|" + (now + 2 * HOUR) + "|0", now + HOUR, "Bins", "", false, now + 2 * HOUR, false, true, false, "gone", "cal");
        Reminder started = new Reminder("cal|ongoing|" + (now - HOUR) + "|0", now - 2 * HOUR, "Bins", "", false, now - HOUR, false, true, false, "ongoing", "cal");
        Reminder far = new Reminder("cal|far|" + (now + 400 * 24 * HOUR) + "|0", now, "Bins", "", false, now + 400 * 24 * HOUR, false, true, false, "far", "cal");
        Reminder there = new Reminder("cal|there|" + (now + 2 * HOUR) + "|0", now + HOUR, "Bins", "", false, now + 2 * HOUR, false, true, false, "there", "cal");
        for (Reminder r : Arrays.asList(ahead, started, far, there)) s.put(r, 1, null);

        ReminderSyncWorker.StandingFindings f = new ReminderSyncWorker.StandingFindings();
        ReminderSyncWorker.noteStandingEvents(f, "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:there\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nDTSTART:20261012T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n", Collections.emptySet());
        Map<String, ReminderSyncWorker.StandingFindings> findings = new HashMap<>();
        findings.put("cal", f);
        // Events not fetched: absence says nothing.
        assertTrue(s.removeWhere(r -> ReminderSyncWorker.dealtWith(findings, r)).isEmpty());

        f.eventsListed = true;
        f.eventsFrom = now;
        f.eventsTo = now + 100 * 24 * HOUR;
        List<StandingStore.Record> gone = s.removeWhere(r -> ReminderSyncWorker.dealtWith(findings, r));
        assertEquals(1, gone.size());
        assertEquals("gone", gone.get(0).reminder.uid);
        assertEquals(3, s.all().size());
    }

    @Test
    public void inZoneMovesOnlyFloatingTimes() {
        long t = 1791788400000L;
        assertEquals(t, ReminderStore.inZone(t, false, "America/New_York", BERLIN));
        assertEquals(t, ReminderStore.inZone(t, true, "", BERLIN));
        assertEquals(t, ReminderStore.inZone(t, true, "Europe/Berlin", BERLIN));
        assertEquals(Reminder.NO_START, ReminderStore.inZone(Reminder.NO_START, true, "America/New_York", BERLIN));
        assertEquals(t - 6 * HOUR, ReminderStore.inZone(t, true, "America/New_York", BERLIN));
    }
}
