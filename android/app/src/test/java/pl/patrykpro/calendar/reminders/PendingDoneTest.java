package pl.patrykpro.calendar.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import org.json.JSONArray;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.TimeZone;

import pl.patrykpro.calendar.vault.MemoryValues;
import pl.patrykpro.calendar.vault.SecretVault;
import pl.patrykpro.calendar.vault.TestKeys;

/** Daybook: the queue of Done taps left to the app is emptied only by what the app acknowledges (AND-1). */
public class PendingDoneTest {
    private static final TimeZone WARSAW = TimeZone.getTimeZone("Europe/Warsaw");
    private static final TimeZone NEW_YORK = TimeZone.getTimeZone("America/New_York");
    private static final long NOW = 1791788400000L; // 2026-10-12T07:00:00Z

    private final MemoryValues file = new MemoryValues();
    private final TestKeys keys = new TestKeys();
    private final SecretVault vault = new SecretVault(file, keys);

    private static List<String> ids(JSONArray items) {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) out.add(items.optJSONObject(i).optString("id"));
        return out;
    }

    @Test
    public void peekLeavesEverythingUntilItIsAcknowledged() {
        String a = PendingDone.add(vault, "cal", "a", 1000, false, "", NOW);
        String b = PendingDone.add(vault, "cal", "b", Reminder.NO_START, false, "", NOW);
        String c = PendingDone.add(vault, "cal", "c", 3000, false, "", NOW);
        assertNotNull(a);
        assertEquals(3, PendingDone.peek(vault, NOW, WARSAW).length());
        // Read again (the app died while working through them): all still there.
        JSONArray items = PendingDone.peek(vault, NOW, WARSAW);
        assertEquals(Arrays.asList(a, b, c), ids(items));
        assertEquals("a", items.optJSONObject(0).optString("uid"));
        assertEquals(1000, items.optJSONObject(0).optLong("due"));
        assertFalse(items.optJSONObject(1).has("due"));

        assertEquals(1, PendingDone.ack(vault, Collections.singletonList(b)));
        assertEquals(Arrays.asList(a, c), ids(PendingDone.peek(vault, NOW, WARSAW)));
        // An unknown id, or one acknowledged twice, changes nothing.
        assertEquals(0, PendingDone.ack(vault, Arrays.asList("nope", b)));
        assertEquals(2, PendingDone.peek(vault, NOW, WARSAW).length());
        assertEquals(2, PendingDone.ack(vault, Arrays.asList(a, c)));
        assertEquals(0, PendingDone.peek(vault, NOW, WARSAW).length());
    }

    @Test
    public void theSameTaskAndDueTimeIsQueuedOnce() {
        String first = PendingDone.add(vault, "cal", "a", 1000, false, "", NOW);
        assertEquals(first, PendingDone.add(vault, "cal", "a", 1000, false, "", NOW + 5));
        assertNotEquals(first, PendingDone.add(vault, "cal", "a", 2000, false, "", NOW));
        assertEquals(2, PendingDone.peek(vault, NOW, WARSAW).length());
    }

    @Test
    public void keepsAtMostFiftyDroppingTheOldest() {
        for (int i = 0; i < PendingDone.MAX + 3; i++) PendingDone.add(vault, "cal", "t" + i, i, false, "", NOW);
        JSONArray items = PendingDone.peek(vault, NOW, WARSAW);
        assertEquals(PendingDone.MAX, items.length());
        assertEquals("t3", items.optJSONObject(0).optString("uid"));
    }

    @Test
    public void anEntryNeverAcknowledgedGoesAfterTwoWeeks() {
        PendingDone.add(vault, "cal", "old", 1, false, "", NOW);
        PendingDone.add(vault, "cal", "new", 2, false, "", NOW + PendingDone.KEEP_MS);
        JSONArray items = PendingDone.peek(vault, NOW + PendingDone.KEEP_MS + 1, WARSAW);
        assertEquals(1, items.length());
        assertEquals("new", items.optJSONObject(0).optString("uid"));
    }

    @Test
    public void anEntryOfAnEarlierVersionGetsAnIdThatLasts() throws Exception {
        vault.putString("reminders.pendingDone", "[{\"cal\":\"cal\",\"uid\":\"u\",\"due\":5},{\"uid\":\"broken\"}]");
        JSONArray first = PendingDone.peek(vault, NOW, WARSAW);
        assertEquals(1, first.length());
        String id = first.optJSONObject(0).optString("id");
        assertFalse(id.isEmpty());
        assertEquals(id, PendingDone.peek(vault, NOW, WARSAW).optJSONObject(0).optString("id"));
        assertEquals(1, PendingDone.ack(vault, Collections.singletonList(id)));
    }

    @Test
    public void aFloatingDueTimeIsGivenInTodaysZone() {
        long nineInNewYork = ReminderStore.sameWallClock(NOW, TimeZone.getTimeZone("UTC"), NEW_YORK);
        PendingDone.add(vault, "cal", "f", nineInNewYork, true, NEW_YORK.getID(), NOW);
        PendingDone.add(vault, "cal", "z", nineInNewYork, false, NEW_YORK.getID(), NOW);
        JSONArray items = PendingDone.peek(vault, NOW, WARSAW);
        // The same 07:00 on the clock, now read in Warsaw; a time with a zone stays the instant it was.
        assertEquals(ReminderStore.sameWallClock(nineInNewYork, NEW_YORK, WARSAW), items.optJSONObject(0).optLong("due"));
        assertEquals(nineInNewYork, items.optJSONObject(1).optLong("due"));
        assertEquals(nineInNewYork, PendingDone.peek(vault, NOW, NEW_YORK).optJSONObject(0).optLong("due"));
    }

    @Test
    public void aVaultThatCannotBeReadKeepsWhatIsQueued() {
        String id = PendingDone.add(vault, "cal", "a", 1, false, "", NOW);
        keys.unavailable = true;
        assertNull(PendingDone.add(vault, "cal", "b", 2, false, "", NOW));
        assertEquals(0, PendingDone.peek(vault, NOW, WARSAW).length());
        assertEquals(0, PendingDone.ack(vault, Collections.singletonList(id)));
        keys.unavailable = false;
        assertEquals(Collections.singletonList(id), ids(PendingDone.peek(vault, NOW, WARSAW)));
    }
}
