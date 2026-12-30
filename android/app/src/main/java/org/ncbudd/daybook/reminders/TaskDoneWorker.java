package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.OutOfQuotaPolicy;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.TimeZone;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import org.ncbudd.daybook.vault.VaultException;

/**
 * Daybook: Done on a task's notification, carried out in the background (the
 * app does not open). A task of a CalDAV calendar is marked completed on the
 * server, or moved on to its next date ({@link TaskCompleter}), as soon as
 * there is a network and again later if the server cannot be reached. One the
 * phone cannot finish itself (a calendar kept on the device, a task with
 * changes not sent yet, a rule it does not know) waits in {@link PendingDone}
 * for the app, which does it the next time it runs.
 */
public class TaskDoneWorker extends Worker {
    private static final String TAG = "CalendarReminders";
    /** Daybook: shares the connection pool with CalDavFetcher, but never retries a PUT silently on connection failure. */
    static final OkHttpClient WRITE_CLIENT = CalDavFetcher.CLIENT.newBuilder()
        .retryOnConnectionFailure(false)
        .build();

    public TaskDoneWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    /** Queues the job; false when WorkManager would not take it (the caller keeps the Done some other way). */
    static boolean enqueue(Context context, DoneRequest done) {
        try {
            Data input = new Data.Builder()
                .putString("cal", done.calendar)
                .putString("uid", done.uid)
                .putLong("due", done.due)
                .putBoolean("floating", done.floating)
                .putString("zone", done.zone)
                .build();
            OneTimeWorkRequest.Builder request = new OneTimeWorkRequest.Builder(TaskDoneWorker.class)
                .setInputData(input)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS);
            // The user waits for it: not held back by battery saver, or because the app was not opened for days.
            // (Before Android 12 this would take a notification of its own.)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST);
            // A second tap (or a snoozed copy's Done) of the same task and due time while the first waits adds nothing.
            WorkManager.getInstance(context).enqueueUniqueWork(done.workName(), ExistingWorkPolicy.KEEP, request.build());
            return true;
        } catch (RuntimeException e) {
            Log.w(TAG, "Task done from a notification: could not queue the job");
            return false;
        }
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        String calendar = getInputData().getString("cal");
        String uid = getInputData().getString("uid");
        long due = getInputData().getLong("due", Reminder.NO_START);
        // Daybook: a due time without a zone was worked out in the zone of the tap; the server's reads in today's.
        boolean floating = getInputData().getBoolean("floating", false);
        String zone = getInputData().getString("zone");
        if (calendar == null || uid == null) return Result.success();
        JSONObject cal = null;
        try {
            JSONArray calendars = ReminderStore.get(context).getConfig().optJSONArray("calendars");
            for (int i = 0; calendars != null && i < calendars.length(); i++) {
                JSONObject c = calendars.optJSONObject(i);
                if (c != null && calendar.equals(c.optString("key"))) cal = c;
            }
        } catch (VaultException e) {
            return getRunAttemptCount() < 5 ? Result.retry() : handOver(context, calendar, uid, due, floating, zone);
        }
        if (leftToTheApp(cal, uid)) return handOver(context, calendar, uid, due, floating, zone);
        try {
            TaskCompleter.Outcome outcome = new TaskCompleter(cal.optString("username"), cal.optString("password"), WRITE_CLIENT)
                .complete(cal.optString("url"), uid, ReminderStore.inZone(due, floating, zone, TimeZone.getDefault()), System.currentTimeMillis());
            Log.i(TAG, "Task done from a notification: " + outcome);
            if (outcome == TaskCompleter.Outcome.NEEDS_APP) return handOver(context, calendar, uid, due, floating, zone);
            // The app (when open) and the reminders, agenda and widget catch up.
            RemindersPlugin.tellApp("tasksChanged");
            ReminderSyncWorker.runOnceUnlessPending(context);
            return Result.success();
        } catch (TaskCompleter.PermanentException e) {
            // The server refuses for good (signed out, calendar gone): trying again changes nothing. The app,
            // with its own sign-in and error messages, does it when it next runs.
            Log.w(TAG, "Task done from a notification: refused, left to the app");
            return handOver(context, calendar, uid, due, floating, zone);
        } catch (IOException | RuntimeException e) {
            // Thrown out of doWork, a failure would end the job and lose the Done.
            Log.w(TAG, "Task done from a notification: will try again");
            // A day of tries; after that the app does it when it next runs.
            return getRunAttemptCount() < 12 ? Result.retry() : handOver(context, calendar, uid, due, floating, zone);
        }
    }

    /**
     * Not a CalDAV calendar the phone can reach, or a task with changes the app has not sent yet: the server
     * does not know it, or not with this due time, and would have it that there is nothing to mark done.
     */
    static boolean leftToTheApp(JSONObject cal, String uid) {
        return cal == null || cal.optString("url").isEmpty() || ReminderSyncWorker.waitingUids(cal).contains(uid);
    }

    private static Result handOver(Context context, String calendar, String uid, long due, boolean floating, String zone) {
        // Not stored (the vault failed): this job keeps the Done and tries again later.
        if (!PendingDone.add(context, calendar, uid, due, floating, zone)) return Result.retry();
        RemindersPlugin.tellApp("pendingDone");
        return Result.success();
    }
}
