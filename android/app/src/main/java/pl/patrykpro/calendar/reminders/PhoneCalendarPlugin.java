package pl.patrykpro.calendar.reminders;

import android.Manifest;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

/**
 * Daybook: the app's handle on the copy of its calendars in Android's own
 * calendar (PhoneCalendarMirror): ask for the calendar permission, copy now,
 * remove the copy, and its status for the settings screen.
 */
@CapacitorPlugin(
    name = "PhoneCalendar",
    permissions = {@Permission(alias = "calendar", strings = {Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR})}
)
public class PhoneCalendarPlugin extends Plugin {

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(toJs(PhoneCalendarMirror.status(getContext())));
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState("calendar") == PermissionState.GRANTED) {
            call.resolve(toJs(PhoneCalendarMirror.status(getContext())));
            return;
        }
        requestPermissionForAlias("calendar", call, "permissionAnswered");
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        call.resolve(toJs(PhoneCalendarMirror.status(getContext())));
    }

    /** Copies now (the background refresh, as soon as there is a network). */
    @PluginMethod
    public void syncNow(PluginCall call) {
        ReminderSyncWorker.runOnce(getContext());
        call.resolve();
    }

    /** Records that the copy is on or off, at once: a copy run under way then writes nothing more and removes what it wrote. */
    @PluginMethod
    public void setEnabled(PluginCall call) {
        PhoneCalendarMirror.setEnabled(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", false)));
        call.resolve();
    }

    /** Removes every Daybook calendar from Android's calendar. */
    @PluginMethod
    public void removeAll(PluginCall call) {
        android.content.Context context = getContext();
        // Its own thread: the removal waits for a copy run under way (PhoneCalendarMirror), which
        // would otherwise hold up every other plugin call.
        new Thread(() -> {
            try {
                PhoneCalendarMirror.removeAll(context);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Could not remove the calendars");
            }
        }).start();
    }

    private static JSObject toJs(JSONObject json) {
        try {
            return JSObject.fromJSONObject(json);
        } catch (Exception e) {
            return new JSObject();
        }
    }
}
