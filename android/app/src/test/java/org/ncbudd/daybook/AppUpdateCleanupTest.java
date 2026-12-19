package org.ncbudd.daybook;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.File;
import okhttp3.MediaType;
import okhttp3.ResponseBody;
import okio.Buffer;
import org.ncbudd.daybook.util.BoundedBody;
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

    @Test
    public void aManifestSentWithoutALengthIsStillBounded() throws Exception {
        Buffer big = new Buffer().write(new byte[(int) AppUpdatePlugin.MAX_MANIFEST + 1]);
        ResponseBody chunked = ResponseBody.create(big, MediaType.parse("application/json"), -1);
        try {
            AppUpdatePlugin.readManifest(chunked);
            org.junit.Assert.fail("read a manifest over the limit");
        } catch (BoundedBody.TooLargeException expected) {
            // refused
        }
        Buffer small = new Buffer().writeUtf8("{\"versionCode\":1}");
        assertEquals("{\"versionCode\":1}", AppUpdatePlugin.readManifest(ResponseBody.create(small, MediaType.parse("application/json"), -1)));
    }

    @Test
    public void olderVersionedAndLegacyApksAreRemovedBeforeRename() throws Exception {
        File dir = Files.createTempDirectory("daybook-updates-old").toFile();
        File legacy = new File(dir, "daybook-update.apk");
        File older = new File(dir, "daybook-update-1000001.apk");
        File keep = new File(dir, "daybook-update-1000002.apk");
        File other = new File(dir, "dl-123.tmp");
        assertTrue(legacy.createNewFile() && older.createNewFile() && keep.createNewFile() && other.createNewFile());
        assertEquals(2, AppUpdatePlugin.deleteOldApks(dir, keep.getName()));
        assertFalse(legacy.exists());
        assertFalse(older.exists());
        assertTrue(keep.exists());
        assertTrue(other.exists());
        assertTrue(keep.delete() && other.delete() && dir.delete());
    }
}
