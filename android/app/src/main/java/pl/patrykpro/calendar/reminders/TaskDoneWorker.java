package pl.patrykpro.calendar.reminders;

import android.content.Context;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.concurrent.TimeUnit;

import pl.patrykpro.calendar.vault.VaultException;

/**
 * Daybook: Done on a task's persistent notification, carried out in the
 * background (the app does not open). A task of a CalDAV calendar is marked
 * completed on the server ({@link TaskCompleter}), as soon as there is a
 * network and again later if the server cannot be reached. One the phone
 * cannot finish itself (a repeating task, a calendar kept on the device) waits
 * in {@link PendingDone} for the app, which does it the next time it runs.
 */
public class TaskDoneWorker extends Worker {
    private static final String TAG = "CalendarReminders";

    public TaskDoneWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void enqueue(Context context, String calendar, String uid, long due) {
        Data input = new Data.Builder().putString("cal", calendar).putString("uid", uid).putLong("due", due).build();
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(TaskDoneWorker.class)
            .setInputData(input)
            .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build();
        WorkManager.getInstance(context).enqueue(request);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        String calendar = getInputData().getString("cal");
        String uid = getInputData().getString("uid");
        long due = getInputData().getLong("due", Reminder.NO_START);
        if (calendar == null || uid == null) return Result.success();
        JSONObject cal = null;
        try {
            JSONArray calendars = ReminderStore.get(context).getConfig().optJSONArray("calendars");
            for (int i = 0; calendars != null && i < calendars.length(); i++) {
                JSONObject c = calendars.optJSONObject(i);
                if (c != null && calendar.equals(c.optString("key"))) cal = c;
            }
        } catch (VaultException e) {
            return getRunAttemptCount() < 5 ? Result.retry() : handOver(context, calendar, uid, due);
        }
        // Not a CalDAV calendar the phone can reach: the app's.
        if (cal == null || cal.optString("url").isEmpty()) return handOver(context, calendar, uid, due);
        try {
            TaskCompleter.Outcome outcome = new TaskCompleter(cal.optString("username"), cal.optString("password"), CalDavFetcher.CLIENT)
                .complete(cal.optString("url"), uid, due, System.currentTimeMillis());
            Log.i(TAG, "Task done from a notification: " + outcome);
            if (outcome == TaskCompleter.Outcome.NEEDS_APP) return handOver(context, calendar, uid, due);
            // The app (when open) and the reminders, agenda and widget catch up.
            RemindersPlugin.tellApp("tasksChanged");
            ReminderSyncWorker.runOnceUnlessPending(context);
            return Result.success();
        } catch (IOException e) {
            Log.w(TAG, "Task done from a notification: will try again");
            // A day of tries; after that the app does it when it next runs.
            return getRunAttemptCount() < 12 ? Result.retry() : handOver(context, calendar, uid, due);
        }
    }

    private static Result handOver(Context context, String calendar, String uid, long due) {
        PendingDone.add(context, calendar, uid, due);
        RemindersPlugin.tellApp("pendingDone");
        return Result.success();
    }
}
