package pl.patrykpro.calendar;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.speech.RecognizerIntent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Daybook: speaking a quick add instead of typing it (src/daybook/speech.ts).
 * The system's own speech screen does the listening (RecognizerIntent), so the
 * app needs no microphone permission and never sees the audio; it gets back
 * the words only.
 */
@CapacitorPlugin(name = "SpeechInput")
public class SpeechInputPlugin extends Plugin {

    private Intent recognizer(String prompt) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        // English: the quick add reads English only.
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.US.toLanguageTag());
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        if (prompt != null && !prompt.isEmpty()) intent.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt);
        return intent;
    }

    /** Whether the phone has a speech screen to send the request to. */
    @PluginMethod
    public void available(PluginCall call) {
        JSObject out = new JSObject();
        out.put("available", recognizer(null).resolveActivity(getContext().getPackageManager()) != null);
        call.resolve(out);
    }

    /** Opens the speech screen; resolves with {@code text} (empty when nothing was said or it was cancelled). */
    @PluginMethod
    public void listen(PluginCall call) {
        try {
            startActivityForResult(call, recognizer(call.getString("prompt")), "heard");
        } catch (ActivityNotFoundException e) {
            call.reject("No speech recognition on this phone", "UNAVAILABLE");
        }
    }

    @ActivityCallback
    private void heard(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String text = "";
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            ArrayList<String> found = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (found != null && !found.isEmpty() && found.get(0) != null) text = found.get(0);
        }
        JSObject out = new JSObject();
        out.put("text", text);
        call.resolve(out);
    }
}
