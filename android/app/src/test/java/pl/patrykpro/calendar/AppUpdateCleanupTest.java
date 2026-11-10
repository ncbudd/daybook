package pl.patrykpro.calendar;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.File;
import java.nio.file.Files;

/** Daybook: a downloaded update is not left in the cache for good (AND-14). */
public class AppUpdateCleanupTest {
    @Test
    public void aDownloadLeftForADayIsDeletedAtStart() throws Exception {
        File dir = Files.createTempDirectory("daybook-updates").toFile();
        File old = new File(dir, "old.apk");
        File fresh = new File(dir, "fresh.apk");
        assertTrue(old.createNewFile() && fresh.createNewFile());
        long now = System.currentTimeMillis();
        assertTrue(old.setLastModified(now - 2 * 24 * 3600_000L));
        assertEquals(1, AppUpdatePlugin.deleteStaleDownloads(dir, now));
        assertFalse(old.exists());
        assertTrue(fresh.exists());
        assertEquals(0, AppUpdatePlugin.deleteStaleDownloads(new File(dir, "missing"), now));
        assertTrue(fresh.delete() && dir.delete());
    }
}
