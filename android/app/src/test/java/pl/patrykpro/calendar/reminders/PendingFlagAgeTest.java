package pl.patrykpro.calendar.reminders;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONObject;
import org.junit.Test;

/** Daybook: a stale "changes wait" flag must not keep the background worker from refreshing a calendar. */
public class PendingFlagAgeTest {
    private static final long NOW = 1_800_000_000_000L;

    private static JSONObject cal(boolean pending, long since) throws Exception {
        JSONObject c = new JSONObject().put("pending", pending);
        if (since != 0) c.put("pendingSince", since);
        return c;
    }

    @Test
    public void aFreshFlagStillSkipsTheCalendar() throws Exception {
        assertTrue(ReminderSyncWorker.pendingBlocks(cal(true, NOW - 60_000), NOW));
        assertTrue(ReminderSyncWorker.pendingBlocks(cal(true, NOW - 9 * 60_000), NOW));
    }

    @Test
    public void anOldOrUnstampedFlagIsIgnored() throws Exception {
        assertFalse(ReminderSyncWorker.pendingBlocks(cal(true, NOW - 11 * 60_000), NOW));
        assertFalse(ReminderSyncWorker.pendingBlocks(cal(true, 0), NOW));
    }

    @Test
    public void noFlagNeverSkips() throws Exception {
        assertFalse(ReminderSyncWorker.pendingBlocks(cal(false, NOW), NOW));
    }
}
