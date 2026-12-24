package org.ncbudd.daybook.reminders;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.ncbudd.daybook.R;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Bridge between the web app and the native reminder engine.
 *
 * The web app pushes the reminders it computed (it knows every calendar,
 * including device-only ones) and the CalDAV account configuration the background
 * worker needs to refresh server calendars on its own.
 */
// The notification permission is asked for by NotificationPrompt, not through Capacitor's permission
// requests, so the annotation declares none.
@CapacitorPlugin(name = "Reminders")
public class RemindersPlugin extends Plugin {

    /** Daybook: the plugin of the running app, if any, for news from the background (TaskDoneWorker). */
    private static volatile RemindersPlugin running;
    private final NotificationPrompt prompt = new NotificationPrompt();

    /** Daybook: tells the app, when it runs, that something changed in the background ("tasksChanged", "pendingDone"). */
    static void tellApp(String event) {
        RemindersPlugin plugin = running;
        if (plugin != null) plugin.notifyListeners(event, new JSObject());
    }

    /**
     * Daybook: the tasks marked done on notifications that wait for the app
     * (PendingDone): {@code items}, each {id, cal, uid, due?}. They stay
     * queued until the app acknowledges them ({@link #ackPendingDone}), so a
     * Done is not lost if the app dies or cannot find the task yet.
     */
    @PluginMethod
    public void takePendingDone(PluginCall call) {
        Context context = getContext();
        getBridge().execute(() -> {
            JSObject res = new JSObject();
            res.put("items", PendingDone.peek(context));
            call.resolve(res);
        });
    }

    /** Daybook: removes the queued Done entries the app has dealt with ({@code ids}, from takePendingDone). */
    @PluginMethod
    public void ackPendingDone(PluginCall call) {
        JSArray ids = call.getArray("ids", new JSArray());
        Context context = getContext();
        getBridge().execute(() -> {
            List<String> list = new ArrayList<>();
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.optString(i, "");
                if (!id.isEmpty()) list.add(id);
            }
            JSObject res = new JSObject();
            res.put("removed", PendingDone.ack(context, list));
            call.resolve(res);
        });
    }

    @Override
    public void load() {
        running = this;
        Context context = getContext();
        // Before the activity starts, as registering a launcher must be.
        prompt.register(getActivity());
        ReminderNotifier.ensureChannel(context);
        ReminderSyncWorker.ensurePeriodic(context);
        new Thread(() -> {
            LegacyAlarms.clearOnce(context);
            ReminderScheduler.rescheduleAll(context);
        }).start();
    }

    @Override
    protected void handleOnDestroy() {
        if (running == this) running = null;
        prompt.clear();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void setReminders(PluginCall call) {
        JSObject sets = call.getObject("sets", new JSObject());
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        Map<String, AppCopy> copies = AppCopy.parse(call.getObject("copies"));
        Context context = getContext();
        getBridge().execute(() -> {
            try {
                Map<String, List<Reminder>> parsed = new HashMap<>();
                Iterator<String> keys = sets.keys();
                while (keys.hasNext()) {
                    String calendarKey = keys.next();
                    JSONArray arr = sets.getJSONArray(calendarKey);
                    List<Reminder> items = new ArrayList<>();
                    for (int i = 0; i < arr.length(); i++) {
                        Reminder r = Reminder.fromJson(arr.getJSONObject(i));
                        // Daybook: the set's key is the item's calendar.
                        if (r != null && r.calendar.isEmpty() && !r.uid.isEmpty()) r = r.forItem(r.persistent, r.task, r.uid, calendarKey);
                        if (r != null) items.add(r);
                    }
                    parsed.put(calendarKey, items);
                }
                ReminderStore store = ReminderStore.get(context);
                store.setEnabled(enabled);
                boolean behind = store.replaceAllSets(parsed, "app", copies);
                // Daybook: reminders turned off take persistent notifications down too.
                if (!enabled) ReminderNotifier.cancelStanding(context, StandingStore.get(context).removeWhere(r -> true));
                int scheduled = ReminderScheduler.rescheduleAll(context);
                JSObject res = new JSObject();
                res.put("scheduled", scheduled);
                res.put("behind", behind);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage(), e);
            }
        });
    }

    /**
     * Daybook: the agenda of the coming days (the widget, the morning summary),
     * as the app sees it: {@code items}, each {title, start, end, allDay?,
     * task?, color?, place?, cal}; and {@code clock}, the app's 12/24-hour setting.
     */
    @PluginMethod
    public void setAgenda(PluginCall call) {
        JSONArray items = call.getArray("items", new JSArray());
        JSONArray calendars = call.getArray("calendars", null);
        String clock = call.getString("clock");
        Map<String, AppCopy> copies = AppCopy.parse(call.getObject("copies"));
        Context context = getContext();
        getBridge().execute(() -> {
            if (clock != null) Clock.save(context, clock);
            // Daybook: the calendars first, for the widgets' choice of them.
            List<AgendaStore.Cal> cals = AgendaStore.parseCalendars(calendars);
            if (calendars != null) AgendaStore.writeCalendars(context, cals);
            Set<String> shown = new HashSet<>();
            for (AgendaStore.Cal c : cals) shown.add(c.id);
            JSObject res = new JSObject();
            res.put("behind", AgendaStore.write(context, AgendaStore.parse(items), shown, copies));
            call.resolve(res);
        });
    }

    @PluginMethod
    public void setSyncConfig(PluginCall call) {
        JSObject config = call.getObject("config", new JSObject());
        try {
            ReminderStore.get(getContext()).setConfig(config);
        } catch (VaultException e) {
            call.reject(e.getMessage());
            return;
        }
        ReminderSyncWorker.ensurePeriodic(getContext());
        call.resolve();
    }

    @PluginMethod
    public void runBackgroundSync(PluginCall call) {
        ReminderSyncWorker.runOnce(getContext());
        call.resolve();
    }

    /**
     * "granted"; "prompt" while the system would still show its dialog: never asked from here, or
     * turned down once with the system ready to explain why it is asked; else "denied", which only
     * the system's settings change (a dialog dismissed without an answer reads the same, and the
     * settings put that right too).
     */
    private String notificationPermission() {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return "granted";
            if (!NotificationPrompt.asked(context)) {
                // Turned down for good through Capacitor's requests, before 1.4.0 (its own record).
                String legacy = context.getSharedPreferences("PluginPermStates", Context.MODE_PRIVATE).getString(Manifest.permission.POST_NOTIFICATIONS, null);
                return "denied".equals(legacy) ? "denied" : "prompt";
            }
            AppCompatActivity activity = getActivity();
            return activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.POST_NOTIFICATIONS) ? "prompt" : "denied";
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled() ? "granted" : "denied";
    }

    private boolean channelEnabled() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        NotificationManager nm = getContext().getSystemService(NotificationManager.class);
        if (nm == null) return true;
        NotificationChannel ch = nm.getNotificationChannel(ReminderNotifier.CHANNEL_ID);
        return ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private boolean ignoringBatteryOptimizations() {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    /** The upcoming reminders, or none when the encrypted store cannot be read right now. */
    private static List<Reminder> upcoming(ReminderStore store) {
        try {
            return store.allUpcoming(System.currentTimeMillis());
        } catch (VaultException e) {
            return new ArrayList<>();
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context context = getContext();
        ReminderStore store = ReminderStore.get(context);
        List<Reminder> upcoming = upcoming(store);
        JSObject res = new JSObject();
        res.put("permission", notificationPermission());
        res.put("asked", NotificationPrompt.asked(context));
        res.put("systemEnabled", NotificationManagerCompat.from(context).areNotificationsEnabled());
        res.put("channelEnabled", channelEnabled());
        res.put("exactAlarms", ReminderScheduler.canScheduleExact(context));
        res.put("ignoringBatteryOptimizations", ignoringBatteryOptimizations());
        res.put("scheduled", store.getScheduledIds().size());
        res.put("upcoming", upcoming.size());
        if (!upcoming.isEmpty()) {
            res.put("nextAt", upcoming.get(0).at);
            res.put("nextTitle", upcoming.get(0).title);
        }
        res.put("workerLastRun", store.getWorkerLastRun());
        res.put("workerLastSuccess", store.getWorkerLastSuccess());
        String err = store.getWorkerLastError();
        if (err != null) res.put("workerLastError", err.isEmpty() ? context.getString(R.string.reminder_sync_failed) : err);
        res.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    /**
     * Asks for the notification permission with the system's dialog. The answer says whether a
     * dialog was on screen (`shown`): the system answers at once, without one, when the person
     * turned the permission down for good, and a request made while the app is not in front is not
     * made at all (Android starts no dialog from the background). Without a dialog the web app opens
     * the system's settings instead or asks again when the app is back in front
     * (src/lib/notificationAccess.ts).
     */
    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        AppCompatActivity activity = getActivity();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || activity == null || "granted".equals(notificationPermission())) {
            answerPermission(call, false);
            return;
        }
        activity.runOnUiThread(() -> {
            if (!prompt.request(activity, shown -> answerPermission(call, shown))) answerPermission(call, false);
        });
    }

    private void answerPermission(PluginCall call, boolean shown) {
        JSObject res = new JSObject();
        res.put("permission", notificationPermission());
        res.put("shown", shown);
        call.resolve(res);
    }

    /**
     * Opens the first of the given settings screens that the device has. Not
     * every device ships every screen, and an exception thrown in a plugin
     * method takes the app down.
     */
    private void openSettings(Intent... candidates) {
        Context context = getContext();
        for (Intent intent : candidates) {
            try {
                context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return;
            } catch (ActivityNotFoundException | SecurityException e) {
                // Try the next, more general screen.
            }
        }
    }

    private Intent appDetails() {
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            openSettings(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName()), appDetails());
        } else {
            // The per-app notification screen has no public action before Android 8.
            openSettings(appDetails());
        }
        call.resolve();
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            openSettings(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getContext().getPackageName())), appDetails());
        }
        call.resolve();
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        // The list of apps and their battery optimisation, where the person picks this one. The direct
        // request needs REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, which the store allows only for a few
        // kinds of app; reminders do not depend on it (exact alarms wake the app).
        openSettings(
            new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS),
            appDetails()
        );
        call.resolve();
    }

    /** Sends a reminder through the full AlarmManager path after a delay. */
    @PluginMethod
    public void testNotification(PluginCall call) {
        int delay = call.getInt("delaySeconds", 5);
        String title = call.getString("title", "Calendar");
        String body = call.getString("body", "Test reminder");
        long at = System.currentTimeMillis() + delay * 1000L;
        ReminderScheduler.scheduleOne(getContext(), new Reminder("test|" + at, at, title, body));
        call.resolve();
    }

    /**
     * Daybook: the persistent notifications on screen, for the app to check
     * against its data: {@code standing}, each {notice, cal, uid, token, task,
     * shownAt}.
     */
    @PluginMethod
    public void listStanding(PluginCall call) {
        Context context = getContext();
        getBridge().execute(() -> {
            JSArray arr = new JSArray();
            try {
                for (StandingStore.Record r : StandingStore.get(context).all()) {
                    JSObject o = new JSObject();
                    o.put("notice", r.reminder.noticeId());
                    o.put("cal", r.reminder.calendar);
                    o.put("uid", r.reminder.uid);
                    o.put("token", r.token());
                    o.put("task", r.reminder.task);
                    o.put("shownAt", r.shownAt);
                    arr.put(o);
                }
            } catch (VaultException e) {
                call.reject(e.getMessage());
                return;
            }
            JSObject res = new JSObject();
            res.put("standing", arr);
            call.resolve(res);
        });
    }

    /** Daybook: takes down the persistent notifications whose items the app found dealt with ({@code notices}). */
    @PluginMethod
    public void clearStanding(PluginCall call) {
        JSArray notices = call.getArray("notices", new JSArray());
        Context context = getContext();
        getBridge().execute(() -> {
            try {
                java.util.Set<Integer> ids = new java.util.HashSet<>();
                for (int i = 0; i < notices.length(); i++) ids.add(notices.getInt(i));
                ReminderNotifier.cancelDealtWith(context, StandingStore.get(context).removeWhere(r -> ids.contains(r.reminder.noticeId())));
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    /**
     * Daybook: the snoozed reminders still to come, for the app to check against its data:
     * {@code snoozed}, each {key, cal, uid, start, task, floating, snoozedAt}.
     */
    @PluginMethod
    public void listSnoozed(PluginCall call) {
        Context context = getContext();
        getBridge().execute(() -> {
            JSArray arr = new JSArray();
            try {
                for (Reminder r : ReminderStore.get(context).snoozed(System.currentTimeMillis())) {
                    JSObject o = new JSObject();
                    o.put("key", r.key);
                    o.put("cal", r.calendar);
                    o.put("uid", r.uid);
                    o.put("start", r.start);
                    o.put("task", r.task);
                    o.put("floating", r.startFloating);
                    o.put("snoozedAt", r.at - ReminderNotifier.SNOOZE_MS);
                    arr.put(o);
                }
            } catch (VaultException e) {
                call.reject(e.getMessage());
                return;
            }
            JSObject res = new JSObject();
            res.put("snoozed", arr);
            call.resolve(res);
        });
    }

    /** Daybook: takes back the snoozed reminders ({@code keys}) whose items the app found done, deleted or moved. */
    @PluginMethod
    public void clearSnoozed(PluginCall call) {
        JSArray keys = call.getArray("keys", new JSArray());
        Context context = getContext();
        getBridge().execute(() -> {
            try {
                java.util.Set<String> gone = new java.util.HashSet<>();
                for (int i = 0; i < keys.length(); i++) gone.add(keys.getString(i));
                ReminderStore.get(context).removeExtras(gone);
                ReminderScheduler.rescheduleAll(context);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void listUpcoming(PluginCall call) {
        List<Reminder> upcoming = upcoming(ReminderStore.get(getContext()));
        JSArray arr = new JSArray();
        for (int i = 0; i < Math.min(50, upcoming.size()); i++) {
            try {
                JSONObject o = upcoming.get(i).toJson();
                arr.put(o);
            } catch (Exception ignored) {
            }
        }
        JSObject res = new JSObject();
        res.put("reminders", arr);
        call.resolve(res);
    }
}
