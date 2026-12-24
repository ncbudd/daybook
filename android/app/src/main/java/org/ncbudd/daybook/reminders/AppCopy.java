package org.ncbudd.daybook.reminders;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;

/**
 * Daybook: how far the app's own copy of a server calendar goes: when its
 * account last synced, and the UIDs of the items changed in the app (or just
 * fetched by it) since. Opened without a network, or before its first sync is
 * through, the app knows less than a background refresh that ran in the
 * meantime: of everything but those items the refresh has the last word.
 */
final class AppCopy {
    final long syncedAt;
    final Set<String> changed;

    AppCopy(long syncedAt, Set<String> changed) {
        this.syncedAt = syncedAt;
        this.changed = changed;
    }

    /** Whether what the server said at {@code serverAt} (0: nothing kept) is newer; a time still to come (the clock was set back) is not. */
    boolean olderThan(long serverAt, long now) {
        return serverAt > syncedAt && serverAt <= now;
    }

    /** By calendar, from the app's {cal: {at, changed: [uid]}}; a calendar it does not name is taken as the app has it. */
    static Map<String, AppCopy> parse(JSONObject copies) {
        if (copies == null) return Collections.emptyMap();
        Map<String, AppCopy> out = new HashMap<>();
        Iterator<String> keys = copies.keys();
        while (keys.hasNext()) {
            String calendar = keys.next();
            JSONObject copy = copies.optJSONObject(calendar);
            if (copy == null) continue;
            Set<String> changed = new HashSet<>();
            JSONArray uids = copy.optJSONArray("changed");
            for (int i = 0; uids != null && i < uids.length(); i++) changed.add(uids.optString(i));
            out.put(calendar, new AppCopy(copy.optLong("at"), changed));
        }
        return out;
    }
}
