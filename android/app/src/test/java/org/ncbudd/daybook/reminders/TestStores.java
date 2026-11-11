package org.ncbudd.daybook.reminders;

import org.ncbudd.daybook.vault.KeyValues;
import org.ncbudd.daybook.vault.SecretVault;

/** Lets tests in other packages build a {@link ReminderStore} on storage of their own. */
public final class TestStores {
    private TestStores() {}

    public static ReminderStore store(KeyValues prefs, SecretVault vault) {
        return new ReminderStore(prefs, vault);
    }
}
