package org.ncbudd.daybook;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Saves a file the page made (an exported calendar, src/lib/importExport.ts)
 * where the user chooses, on the system's own screen, which needs no
 * permission. The WebView has no downloads of its own: a download link in the
 * page does nothing here.
 */
@CapacitorPlugin(name = "SaveFile")
public class SaveFilePlugin extends Plugin {

    /** The text waiting for a place; one at a time, as the system's screen is. */
    private String pending;

    @PluginMethod
    public void save(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("Nothing to save.");
            return;
        }
        // Held here and not in the call: Capacitor puts a waiting call's data in the activity's
        // saved state, where a whole calendar is too large and would stop the app.
        call.getData().remove("text");
        pending = text;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("type", "text/calendar"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("name", "calendar.ics"));
        try {
            startActivityForResult(call, intent, "placeChosen");
        } catch (ActivityNotFoundException e) {
            pending = null;
            call.reject("This phone has no app for saving files.");
        }
    }

    @ActivityCallback
    private void placeChosen(PluginCall call, ActivityResult result) {
        String text = pending;
        pending = null;
        Uri uri = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (uri != null && text == null) {
            // Android stopped the app while the screen was open: the text is gone, and so is the
            // page that asked, so it is said here. What was chosen stays: it may be an older file.
            Toast.makeText(getContext(), R.string.save_file_lost, Toast.LENGTH_LONG).show();
        }
        if (call == null) return;
        if (uri == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        if (text == null) {
            call.reject("The file could not be saved. Try again.");
            return;
        }
        // Off the main thread: the place may be a cloud folder.
        new Thread(() -> {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException("no stream");
                out.write(text.getBytes(StandardCharsets.UTF_8));
            } catch (Exception e) {
                call.reject("The file could not be saved.");
                return;
            }
            call.resolve(new JSObject().put("saved", true));
        }).start();
    }
}
