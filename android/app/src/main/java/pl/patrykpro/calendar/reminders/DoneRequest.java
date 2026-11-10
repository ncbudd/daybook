package pl.patrykpro.calendar.reminders;

/**
 * Daybook: what Done on a task's notification marks done: the task's
 * calendar, UID and due time, and whether that time follows the wall clock
 * (with the zone it was worked out in). It comes from the notification's own
 * extras (ReminderNotifier puts them on the Done action), so a tap does not
 * depend on the vault; a notification posted by an earlier version has none,
 * and then the standing record says it.
 */
final class DoneRequest {
    static final String EXTRA_CAL = "pl.patrykpro.calendar.done.cal";
    static final String EXTRA_UID = "pl.patrykpro.calendar.done.uid";
    static final String EXTRA_DUE = "pl.patrykpro.calendar.done.due";
    static final String EXTRA_FLOATING = "pl.patrykpro.calendar.done.floating";
    static final String EXTRA_ZONE = "pl.patrykpro.calendar.done.zone";

    final String calendar;
    final String uid;
    final long due;
    final boolean floating;
    final String zone;

    DoneRequest(String calendar, String uid, long due, boolean floating, String zone) {
        this.calendar = calendar;
        this.uid = uid;
        this.due = due;
        this.floating = floating;
        this.zone = zone == null ? "" : zone;
    }

    /** Whether the notification's extras name the task (a Done of this version). */
    static boolean named(String calendar, String uid) {
        return calendar != null && !calendar.isEmpty() && uid != null && !uid.isEmpty();
    }

    /**
     * The task to mark done: from the extras when they name it, else from the
     * standing {@code record}. Null when neither does; the caller then leaves
     * the notification on screen, so the user can tap again.
     */
    static DoneRequest of(String calendar, String uid, long due, boolean floating, String zone, StandingStore.Record record) {
        if (named(calendar, uid)) return new DoneRequest(calendar, uid, due, floating, zone);
        if (record == null || !record.reminder.task || !named(record.reminder.calendar, record.reminder.uid)) return null;
        return new DoneRequest(record.reminder.calendar, record.reminder.uid, record.reminder.start, record.reminder.floating, record.zone);
    }

    /** One background job per task and due time: a second tap, or a snoozed copy's Done, adds nothing. */
    String workName() {
        return "task-done|" + calendar + "|" + uid + "|" + due;
    }
}
