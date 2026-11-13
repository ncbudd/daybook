package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.SharedPreferences;

import org.junit.Test;

import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;

/** Daybook: the persisted "switched off" flag that a copy run checks at its start and before it writes. */
public class PhoneCalendarDisabledTest {
    /** A SharedPreferences that keeps booleans in a map. */
    private static SharedPreferences prefs() {
        Map<String, Object> values = new HashMap<>();
        Object editor = Proxy.newProxyInstance(
            SharedPreferences.Editor.class.getClassLoader(),
            new Class<?>[] {SharedPreferences.Editor.class},
            (proxy, method, args) -> {
                if (method.getName().equals("putBoolean")) values.put((String) args[0], args[1]);
                if (method.getName().equals("commit")) return true;
                return method.getReturnType() == SharedPreferences.Editor.class ? proxy : null;
            });
        return (SharedPreferences) Proxy.newProxyInstance(
            SharedPreferences.class.getClassLoader(),
            new Class<?>[] {SharedPreferences.class},
            (proxy, method, args) -> {
                if (method.getName().equals("getBoolean")) return values.containsKey(args[0]) ? values.get(args[0]) : args[1];
                if (method.getName().equals("edit")) return editor;
                return null;
            });
    }

    @Test
    public void aStaleWorkerMayNotRemoveACopyTurnedOnSince() {
        SharedPreferences p = prefs();
        PhoneCalendarMirror.setDisabled(p, true);
        assertTrue(PhoneCalendarMirror.shouldRemoveWhenOff(p));
        // The app turns the copy on while the worker still holds the old configuration.
        PhoneCalendarMirror.setDisabled(p, false);
        assertFalse(PhoneCalendarMirror.shouldRemoveWhenOff(p));
    }

    @Test
    public void isOnUntilTurnedOffAndOnAgainWhenTurnedOn() {
        SharedPreferences p = prefs();
        assertFalse(PhoneCalendarMirror.isDisabled(p));
        PhoneCalendarMirror.setDisabled(p, true);
        assertTrue(PhoneCalendarMirror.isDisabled(p));
        PhoneCalendarMirror.setDisabled(p, false);
        assertFalse(PhoneCalendarMirror.isDisabled(p));
    }
}
