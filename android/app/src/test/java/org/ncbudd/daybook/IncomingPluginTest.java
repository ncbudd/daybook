package org.ncbudd.daybook;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class IncomingPluginTest {
    private static final String OWN = "org.ncbudd.daybook";

    @Test
    public void allowsOtherAppsContentProviders() {
        assertTrue(IncomingPlugin.isAllowedAuthority("content", "com.example.mail.provider", OWN));
        assertTrue(IncomingPlugin.isAllowedAuthority("CONTENT", "0@com.example.mail.provider", OWN));
        assertTrue(IncomingPlugin.isAllowedAuthority("content", "org.ncbudd.daybookother.provider", OWN));
    }

    @Test
    public void refusesOwnProvidersIncludingMultiUserAndCaseVariants() {
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "org.ncbudd.daybook", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "org.ncbudd.daybook.updates", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "0@org.ncbudd.daybook.updates", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "10@org.ncbudd.daybook", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "0@ORG.NCBUDD.DAYBOOK.UPDATES", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "Org.Ncbudd.Daybook.Updates", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("file", "com.example.mail.provider", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority("content", "0@", OWN));
        assertFalse(IncomingPlugin.isAllowedAuthority(null, "com.example.mail.provider", OWN));
    }
}
