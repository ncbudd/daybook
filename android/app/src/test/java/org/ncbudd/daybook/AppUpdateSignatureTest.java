package org.ncbudd.daybook;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Daybook: latest.json signatures as scripts/daybook-publish.mjs makes them (Node, real update key). */
public class AppUpdateSignatureTest {
    private static final String URL = "https://updates.ncbudd.org/daybook/Daybook-1.0.15.apk";
    private static final String SHA = "abababababababababababababababababababababababababababababababab";
    /** Made once with the real key by the publish script's code, for this text. */
    private static final String SIGNATURE = "MEYCIQCOIlKWIMbxoeuGXgdpNmjWBUS++ab/THlwgKBO1q4MywIhAJYdWoXvnj54GgPV1TX4UWJsgrgsZGyFMAMUNCYpIXBZ";

    @Test
    public void notesAreSignedOnTheirOwn() {
        String notes = AppUpdatePlugin.signedNotes(1000015, "Fixes.\nAnd more.");
        assertEquals("daybook-update-notes-v1\n1000015\nFixes.\nAnd more.", notes);
        // Unsigned, or signed for something else: not shown.
        assertFalse(AppUpdatePlugin.signedByUs(notes, ""));
        assertFalse(AppUpdatePlugin.signedByUs(notes, SIGNATURE));
    }

    @Test
    public void signedTextIsWhatThePublishScriptSigns() {
        assertEquals("daybook-update-v1\n1000015\n1.0.15\n" + URL + "\n" + SHA + "\n3700000", AppUpdatePlugin.signedText(1000015, "1.0.15", URL, SHA.toUpperCase(), 3700000));
    }

    @Test
    public void acceptsOurSignatureAndNothingElse() {
        String text = AppUpdatePlugin.signedText(1000015, "1.0.15", URL, SHA, 3700000);
        assertTrue(AppUpdatePlugin.signedByUs(text, SIGNATURE));
        // Any field changed: another APK, version or size.
        assertFalse(AppUpdatePlugin.signedByUs(AppUpdatePlugin.signedText(1000016, "1.0.15", URL, SHA, 3700000), SIGNATURE));
        assertFalse(AppUpdatePlugin.signedByUs(AppUpdatePlugin.signedText(1000015, "1.0.15", URL.replace("15", "16"), SHA, 3700000), SIGNATURE));
        assertFalse(AppUpdatePlugin.signedByUs(text.replace("abab", "abac"), SIGNATURE));
        assertFalse(AppUpdatePlugin.signedByUs(text, ""));
        assertFalse(AppUpdatePlugin.signedByUs(text, null));
        assertFalse(AppUpdatePlugin.signedByUs(text, "bm90IGEgc2lnbmF0dXJl"));
    }
}
