package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.ncbudd.daybook.vault.MemoryValues;
import org.ncbudd.daybook.vault.SecretVault;
import org.ncbudd.daybook.vault.TestKeys;

/** Daybook: persistent notifications (src/lib/persistent.ts) on the native side. */
public class PersistentReminderTest {
    private static StandingStore store() {
        SecretVault vault = new SecretVault(new MemoryValues(), new TestKeys());
        return new StandingStore(new StandingStore.Storage() {
            @Override
            public String read() throws org.ncbudd.daybook.vault.VaultException {
                return vault.getString("standing");
            }

            @Override
            public void write(String value) throws org.ncbudd.daybook.vault.VaultException {
                if (value == null) vault.remove("standing");
                else vault.putString("standing", value);
            }
        });
    }

    private static Reminder task(String key, String uid, long due) {
        return new Reminder(key, due - 600000, "Pay rent", "", false, due, false, true, true, uid, "cal");
    }

    private static Reminder event(String key, String uid, long start) {
        return new Reminder(key, start - 600000, "Bins", "", false, start, false, true, false, uid, "cal");
    }

    @Test
    public void flagsSurviveTheStoreAndSnoozeAndMove() throws Exception {
        Reminder r = task("cal|t|1000|-600000", "t", 1000);
        Reminder back = Reminder.fromJson(new JSONObject(r.toJson().toString()));
        assertNotNull(back);
        assertTrue(back.persistent && back.task && back.standing());
        assertEquals("t", back.uid);
        assertEquals("cal", back.calendar);
        assertTrue(r.snoozed("k|snooze5", 5).standing());
        assertTrue(r.moved(7, 8).persistent);
        // Without an item it cannot be checked, so it is an ordinary notification.
        assertFalse(new Reminder("k", 1, "t", "b", false, 2, false, true, false, "", "").standing());
        // Written by an earlier version: nothing of this.
        Reminder old = Reminder.fromJson(new JSONObject("{\"key\":\"k\",\"at\":1,\"title\":\"x\",\"body\":\"\"}"));
        assertFalse(old.persistent || old.task || old.standing());
    }

    @Test
    public void tokensMatchTheWebApp() {
        assertEquals("uid", StandingStore.token("uid", false, 123));
        assertEquals("uid|123", StandingStore.token("uid", true, 123));
    }

    @Test
    public void keepsOneRecordPerItemWithAStableNonce() throws Exception {
        StandingStore s = store();
        Reminder app = task("u.ics|1000|10", "t", 1000);
        String nonce = s.put(app, 50, null);
        assertEquals(nonce, s.put(app, 60, null));
        assertEquals(50, s.find(app.noticeId()).shownAt);
        // The background refresh keys the same task differently: one record, the newer.
        Reminder worker = task("cal|t|1000|-600000", "t", 1000);
        List<StandingStore.Record> replaced = new ArrayList<>();
        s.put(worker, 70, replaced);
        assertEquals(1, replaced.size());
        assertEquals(app.noticeId(), replaced.get(0).reminder.noticeId());
        assertEquals(1, s.all().size());
        assertNull(s.find(app.noticeId()));
        assertTrue(s.remove(worker.noticeId()));
        assertTrue(s.all().isEmpty());
    }

    @Test
    public void keepsAtMostFiftyDroppingTheOldest() throws Exception {
        StandingStore s = store();
        for (int i = 0; i < StandingStore.MAX_RECORDS + 5; i++) s.put(event("k" + i + "|1|1", "u" + i, 1), i, null);
        assertEquals(StandingStore.MAX_RECORDS, s.all().size());
        assertNull(s.find(event("k0|1|1", "u0", 1).noticeId()));
    }

    @Test
    public void theRefreshDropsOnlyWhatTheServerShowsDealtWith() throws Exception {
        String events = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VEVENT\r\nUID:kept\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nDTSTART:20261012T070000Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:off\r\nDTSTART:20261012T070000Z\r\nEND:VEVENT\r\n"
            + "BEGIN:VEVENT\r\nUID:cancelled\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nSTATUS:CANCELLED\r\nDTSTART:20261012T070000Z\r\nEND:VEVENT\r\n"
            + "END:VCALENDAR\r\n";
        String tasks = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VTODO\r\nUID:open\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nDUE:20261012T070000Z\r\nEND:VTODO\r\n"
            + "END:VCALENDAR\r\n";
        ReminderSyncWorker.StandingFindings f = new ReminderSyncWorker.StandingFindings();
        ReminderSyncWorker.noteStandingEvents(f, events, Collections.emptySet());
        ReminderSyncWorker.noteStandingTasks(f, tasks);
        f.tasksListed = true;
        Map<String, ReminderSyncWorker.StandingFindings> findings = new HashMap<>();
        findings.put("cal", f);
        long due = 1791788400000L; // 2026-10-12T07:00:00Z

        StandingStore s = store();
        s.put(event("a|1|1", "kept", due), 1, null);
        s.put(event("b|1|1", "off", due), 1, null);
        s.put(event("c|1|1", "cancelled", due), 1, null);
        s.put(event("d|1|1", "outOfRange", due), 1, null);
        s.put(task("e|1|1", "open", due), 1, null);
        s.put(task("f|1|1", "completedOrDeleted", due), 1, null);
        s.put(task("g|1|1", "open", due - 86400000L), 1, null);
        List<StandingStore.Record> gone = s.removeWhere(r -> ReminderSyncWorker.dealtWith(findings, r));
        List<String> uids = new ArrayList<>();
        for (StandingStore.Record r : gone) uids.add(r.reminder.uid + (r.reminder.task ? "@" + r.reminder.start : ""));
        Collections.sort(uids);
        assertEquals(List.of("cancelled", "completedOrDeleted@" + due, "off", "open@" + (due - 86400000L)), uids);
        assertEquals(3, s.all().size());
    }

    @Test
    public void theRefreshMarksItsRemindersPersistent() {
        String ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:e\r\nSUMMARY:Bins\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nDTSTART:20261012T070000Z\r\n"
            + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        List<Reminder> out = new ArrayList<>();
        ReminderSyncWorker.collectEvents("cal", ics, 0, Long.MAX_VALUE, "Untitled", out);
        assertEquals(1, out.size());
        assertTrue(out.get(0).standing());
        assertFalse(out.get(0).task);
        assertEquals("e", out.get(0).uid);
    }

    @Test
    public void nonPersistentTasksCanStillOfferDoneFromNotifications() {
        Reminder plainTask = new Reminder("cal|t|1000|0", 1000, "Pay rent", "", false, 1000, false, false, true, "t", "cal");
        assertFalse(plainTask.standing());
        assertTrue(plainTask.canDone());
        assertTrue(plainTask.snoozed("cal|t|1000|snooze2000", 2000).canDone());
        assertFalse(event("cal|e|1000|0", "e", 1000).canDone());
        assertFalse(new Reminder("cal|t|1000|0", 1000, "No id", "", false, 1000, false, false, true, "", "cal").canDone());
    }

    @Test
    public void snoozedFloatingTaskKeepsStartFloatingWhileSnoozeAlarmStaysFixed() throws Exception {
        java.util.TimeZone before = java.util.TimeZone.getDefault();
        try {
            java.util.TimeZone ny = java.util.TimeZone.getTimeZone("America/New_York");
            java.util.TimeZone berlin = java.util.TimeZone.getTimeZone("Europe/Berlin");
            java.util.TimeZone.setDefault(ny);
            java.util.Calendar c = java.util.Calendar.getInstance(ny);
            c.clear();
            c.set(2026, java.util.Calendar.NOVEMBER, 5, 9, 0, 0);
            long nyNine = c.getTimeInMillis();

            Reminder floatingTask = new Reminder("cal|t|" + nyNine + "|0", nyNine, "Pay rent", "", true, nyNine, false, true, true, "t", "cal");
            Reminder snoozed = floatingTask.snoozed("cal|t|" + nyNine + "|0|snooze1", nyNine + 600_000L);
            assertFalse(snoozed.floating);
            assertTrue(snoozed.startFloating);
            // Round-trips through JSON cleanly.
            Reminder back = Reminder.fromJson(new JSONObject(snoozed.toJson().toString()));
            assertNotNull(back);
            assertFalse(back.floating);
            assertTrue(back.startFloating);

            // Stored in StandingStore while in NY, then read in Berlin: currentStart() shifts to 09:00 Berlin.
            StandingStore s = store();
            s.put(back, nyNine + 600_000L, null);
            java.util.TimeZone.setDefault(berlin);
            StandingStore.Record rec = s.find(back.noticeId());
            assertNotNull(rec);
            assertEquals(ReminderStore.inZone(nyNine, true, "America/New_York", berlin), rec.currentStart());
        } finally {
            java.util.TimeZone.setDefault(before);
        }
    }

    @Test
    public void readOnlyTasksNeverOfferDoneAcrossStorageAndSnooze() throws Exception {
        Reminder ro = new Reminder("cal|t|1000|0", 1000, "Shared task", "", false, 1000, false, true, true, "t", "cal", true);
        assertTrue(ro.readOnly);
        assertFalse(ro.canDone());
        assertFalse(ro.snoozed("cal|t|1000|0|snooze1", 2000).canDone());
        assertTrue(ro.snoozed("cal|t|1000|0|snooze1", 2000).readOnly);
        assertTrue(ro.moved(1500, 1500).readOnly);
        assertTrue(ro.forItem(true, true, "t", "cal").readOnly);
        Reminder back = Reminder.fromJson(new JSONObject(ro.toJson().toString()));
        assertNotNull(back);
        assertTrue(back.readOnly);
        assertFalse(back.canDone());

        String ics = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Shared\r\nDUE:20261012T070000Z\r\n"
            + "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        List<Reminder> out = new ArrayList<>();
        ReminderSyncWorker.collectTasks("ro-cal", ics, 0, Long.MAX_VALUE, "Untitled", true, out);
        assertEquals(1, out.size());
        assertTrue(out.get(0).readOnly);
        assertFalse(out.get(0).canDone());
    }

    @Test
    public void aTaskInAZoneThePhoneDoesNotKnowKeepsItsNotificationWhileItIsOpen() {
        // The app reads the zone from the VTIMEZONE; the phone alone would have another due time for the same task.
        String open = "BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:rent\r\nDUE;TZID=Custom Office Time:20261012T090000\r\nX-DAYBOOK-PERSISTENT:TRUE\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        StandingStore.Record shown = new StandingStore.Record(task("rent|1|1", "rent", 1791788400000L - 5 * 3600000L), 1, "");
        ReminderSyncWorker.StandingFindings f = new ReminderSyncWorker.StandingFindings();
        ReminderSyncWorker.noteStandingTasks(f, open);
        f.tasksListed = true;
        assertFalse(ReminderSyncWorker.dealtWith(Collections.singletonMap("cal", f), shown));
        // Done: no longer listed among the open ones.
        ReminderSyncWorker.StandingFindings done = new ReminderSyncWorker.StandingFindings();
        done.tasksListed = true;
        assertTrue(ReminderSyncWorker.dealtWith(Collections.singletonMap("cal", done), shown));
    }

    @Test
    public void noteStandingTasksTracksOpenNonPersistentTasksToo() {
        String tasks = "BEGIN:VCALENDAR\r\n"
            + "BEGIN:VTODO\r\nUID:plain\r\nDUE:20261012T070000Z\r\nEND:VTODO\r\n"
            + "BEGIN:VTODO\r\nUID:done\r\nSTATUS:COMPLETED\r\nDUE:20261012T070000Z\r\nEND:VTODO\r\n"
            + "BEGIN:VTODO\r\nDUE:20261012T070000Z\r\nEND:VTODO\r\n"
            + "END:VCALENDAR\r\n";
        ReminderSyncWorker.StandingFindings f = new ReminderSyncWorker.StandingFindings();
        ReminderSyncWorker.noteStandingTasks(f, tasks);
        long due = 1791788400000L; // 2026-10-12T07:00:00Z
        assertTrue(f.openTasks.contains(StandingStore.token("plain", true, due)));
        assertFalse(f.openTasks.contains(StandingStore.token("done", true, due)));
        assertFalse(f.openTasks.contains(StandingStore.token("null", true, due)));
        assertTrue(f.tasksOutstanding.isEmpty());
    }
}
