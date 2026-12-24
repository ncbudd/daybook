package org.ncbudd.daybook;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.CalendarContract;
import android.provider.OpenableColumns;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.ncbudd.daybook.reminders.AgendaWidgetProvider;
import org.ncbudd.daybook.reminders.OpenItem;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Daybook: calendar files and links Daybook is opened with (AndroidManifest.xml's
 * intent filters): an .ics file (an invitation in an email app, a download) and
 * webcal:// links. The page asks with {@code take()} at start and on the
 * {@code incoming} event, and gets each one once: {@code {kind: "ics", text,
 * name}} or {@code {kind: "webcal", url}} (src/daybook/useIncomingLinks.ts).
 * Also Android's calendar intents (CalendarIntents): INSERT/EDIT of an event
 * gives {@code {kind: "new-event", ...}} for the editor to fill in, and VIEW
 * content://com.android.calendar/time/&lt;ms&gt; opens that day.
 * Files are read here, through the content resolver, as the page cannot read
 * another app's content:// address; anything over 10 MB is left alone.
 */
@CapacitorPlugin(name = "Incoming")
public class IncomingPlugin extends Plugin {

    static final int MAX_BYTES = 10 * 1024 * 1024;

    private JSObject pending;

    @Override
    public void load() {
        if (getActivity() != null) take(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (take(intent)) notifyListeners("incoming", new JSObject());
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSObject out = new JSObject();
        synchronized (this) {
            out.put("item", pending != null ? pending : JSObject.NULL);
            pending = null;
        }
        call.resolve(out);
    }

    /** Reads what {@code intent} carries, if anything; true when there is something new. */
    private boolean take(Intent intent) {
        if (intent == null) return false;
        // Daybook: opened again from the recent apps, the system hands over what the app was first
        // started with: that was dealt with then.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        String action = intent.getAction();
        JSObject item = null;
        Uri file = null;
        try {
            // Daybook: the widget's + (a new event or task) and a tapped day (AgendaWidgetProvider).
            String widgetAction = intent.getStringExtra(AgendaWidgetProvider.EXTRA_ACTION);
            if (AgendaWidgetProvider.ACTION_NEW_EVENT.equals(widgetAction) || AgendaWidgetProvider.ACTION_NEW_TASK.equals(widgetAction)
                    || AgendaWidgetProvider.ACTION_OPEN_TODAY.equals(widgetAction) || AgendaWidgetProvider.ACTION_OPEN_TASKS.equals(widgetAction)) {
                item = new JSObject();
                item.put("kind", "action");
                item.put("action", widgetAction);
                intent.removeExtra(AgendaWidgetProvider.EXTRA_ACTION);
            } else if (AgendaWidgetProvider.ACTION_OPEN_DAY.equals(widgetAction)
                    && CalendarIntents.plausibleTime(intent.getLongExtra(AgendaWidgetProvider.EXTRA_DAY, Long.MIN_VALUE))) {
                item = new JSObject();
                item.put("kind", "action");
                item.put("action", widgetAction);
                item.put("day", intent.getLongExtra(AgendaWidgetProvider.EXTRA_DAY, 0));
                intent.removeExtra(AgendaWidgetProvider.EXTRA_ACTION);
                intent.removeExtra(AgendaWidgetProvider.EXTRA_DAY);
            } else if (OpenItem.ACTION.equals(widgetAction)) {
                // Daybook: a tapped reminder: its event or task.
                item = OpenItem.take(intent);
            } else if (Intent.ACTION_INSERT.equals(action) || Intent.ACTION_EDIT.equals(action)) {
                // Daybook: "Add to calendar" for a date tapped in a message or an email (and any app's
                // INSERT/EDIT of a calendar event): a new event filled in from the extras, which the
                // user checks and saves. An EDIT of another calendar app's event cannot reach that
                // event, so it is a new event too, as in Google Calendar without the event's id.
                item = newEventFrom(intent);
            } else if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null
                    && CalendarIntents.CALENDAR_AUTHORITY.equals(intent.getData().getAuthority())) {
                // Daybook: content://com.android.calendar/time/<ms>: that day in the day view. Never read
                // as a file. Other paths (an event of Android's calendar) just open the app.
                long ms = CalendarIntents.timeFromPath(intent.getData().getPath());
                if (ms != -1) {
                    item = new JSObject();
                    item.put("kind", "action");
                    item.put("action", AgendaWidgetProvider.ACTION_OPEN_DAY);
                    item.put("day", ms);
                }
            } else if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
                Uri uri = intent.getData();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
                if (scheme.equals("webcal") || scheme.equals("webcals")) {
                    item = new JSObject();
                    item.put("kind", "webcal");
                    item.put("url", uri.toString());
                } else if (scheme.equals("content")) {
                    file = uri;
                }
            } else if (Intent.ACTION_SEND.equals(action)) {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri != null) file = uri;
            }
        } catch (Exception e) {
            item = null;
            file = null;
        }
        if (file != null && !mayRead(file)) file = null;
        if (item == null && file == null) return false;
        // Taken: a recreated activity (rotation, a theme change) does not add it again.
        intent.setAction(Intent.ACTION_MAIN);
        intent.setData(null);
        intent.removeExtra(Intent.EXTRA_STREAM);
        if (file != null) {
            // Daybook: read off the main thread (a slow or cloud-backed provider would freeze the
            // start); the page is told when it is in. Kept for a listener added later.
            final Uri uri = file;
            new Thread(() -> {
                JSObject read;
                try {
                    read = readFile(uri);
                } catch (Exception e) {
                    read = null;
                }
                if (read == null) return;
                synchronized (this) {
                    pending = read;
                }
                notifyListeners("incoming", new JSObject(), true);
            }).start();
            return false;
        }
        synchronized (this) {
            pending = item;
        }
        return true;
    }

    /**
     * A new event from CalendarContract's extras, each one only when present and
     * sensible: {@code {kind: "new-event", begin?, end?, allDay?, title?,
     * description?, location?}}. Times are epoch ms; an all-day begin is, by
     * Android's convention, midnight UTC of the day (the page reads it so).
     */
    private static JSObject newEventFrom(Intent intent) {
        JSObject item = new JSObject();
        item.put("kind", "new-event");
        long begin = intent.getLongExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, Long.MIN_VALUE);
        long end = intent.getLongExtra(CalendarContract.EXTRA_EVENT_END_TIME, Long.MIN_VALUE);
        if (CalendarIntents.plausibleTime(begin)) {
            item.put("begin", begin);
            if (CalendarIntents.plausibleTime(end) && end >= begin) item.put("end", end);
        }
        if (intent.hasExtra(CalendarContract.EXTRA_EVENT_ALL_DAY)) {
            item.put("allDay", intent.getBooleanExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, false));
        }
        putText(item, "title", intent.getExtras(), CalendarContract.Events.TITLE, CalendarIntents.MAX_TITLE);
        putText(item, "description", intent.getExtras(), CalendarContract.Events.DESCRIPTION, CalendarIntents.MAX_DESCRIPTION);
        putText(item, "location", intent.getExtras(), CalendarContract.Events.EVENT_LOCATION, CalendarIntents.MAX_LOCATION);
        return item;
    }

    private static void putText(JSObject item, String key, Bundle extras, String extra, int max) {
        if (extras == null) return;
        String text = CalendarIntents.clean(extras.getCharSequence(extra), max);
        if (text != null) item.put(key, text);
    }

    /**
     * Only files another app hands over: never a file:// path (read with
     * Daybook's own access, it could be Daybook's private data) and never one
     * of Daybook's own providers (including multi-user {@code <userId>@} forms).
     */
    static boolean isAllowedAuthority(String scheme, String authority, String ownPackage) {
        if (scheme == null || !"content".equals(scheme.toLowerCase(Locale.ROOT))) return false;
        if (authority == null || authority.isEmpty()) return false;
        int at = authority.lastIndexOf('@');
        String host = (at >= 0 ? authority.substring(at + 1) : authority).toLowerCase(Locale.ROOT);
        if (host.isEmpty()) return false;
        String own = ownPackage == null ? "" : ownPackage.toLowerCase(Locale.ROOT);
        return !host.equals(own) && !host.startsWith(own + ".");
    }

    private boolean mayRead(Uri uri) {
        return isAllowedAuthority(uri.getScheme(), uri.getAuthority(), getContext().getPackageName());
    }

    private JSObject readFile(Uri uri) throws Exception {
        if (!mayRead(uri)) return null;
        String name = null;
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {
            // No name: the sheet shows none.
        }
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[16384];
            int n;
            while ((n = in.read(chunk)) > 0) {
                buf.write(chunk, 0, n);
                if (buf.size() > MAX_BYTES) return null;
            }
            JSObject item = new JSObject();
            item.put("kind", "ics");
            item.put("text", new String(buf.toByteArray(), StandardCharsets.UTF_8));
            if (name != null) item.put("name", name);
            return item;
        }
    }
}
