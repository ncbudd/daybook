package org.ncbudd.daybook;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Daybook: speaking a quick add instead of typing it (src/daybook/speech.ts).
 *
 * In the app ({@code start}): Android's speech recognizer listens while the
 * page shows its own listening state and the words as they come
 * ({@code partial}, {@code level}, {@code result}, {@code error} events). This
 * needs the microphone permission, asked the first time.
 *
 * Without it ({@code listen}): the system's own speech screen, which needs no
 * permission for the app (it listens, not Daybook).
 */
@CapacitorPlugin(name = "SpeechInput", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") })
public class SpeechInputPlugin extends Plugin {

    /** The recognizer listening now; main thread only. */
    private SpeechRecognizer recognizer;
    private long lastLevel;

    private Intent request(String prompt) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        // English: the quick add reads English only.
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.US.toLanguageTag());
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        if (prompt != null && !prompt.isEmpty()) intent.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt);
        return intent;
    }

    /** What the phone offers: listening in the app, the speech screen, and the microphone permission's state. */
    @PluginMethod
    public void available(PluginCall call) {
        Context ctx = getContext();
        JSObject out = new JSObject();
        boolean inApp = SpeechRecognizer.isRecognitionAvailable(ctx);
        boolean screen = request(null).resolveActivity(ctx.getPackageManager()) != null;
        out.put("available", inApp || screen);
        out.put("inApp", inApp);
        out.put("screen", screen);
        out.put("permission", getPermissionState("microphone").toString().toLowerCase(Locale.ROOT));
        call.resolve(out);
    }

    // ----- In the app -----

    /** Starts listening; resolves once it has started. Rejects with DENIED when the microphone permission is refused. */
    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphoneAnswered");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void microphoneAnswered(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) begin(call);
        else call.reject("Microphone permission refused", "DENIED");
    }

    private void begin(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active screen", "UNAVAILABLE");
            return;
        }
        activity.runOnUiThread(() -> {
            Context ctx = getContext();
            end();
            if (ctx == null || !SpeechRecognizer.isRecognitionAvailable(ctx)) {
                call.reject("No speech recognition on this phone", "UNAVAILABLE");
                return;
            }
            SpeechRecognizer r;
            try {
                r = SpeechRecognizer.createSpeechRecognizer(ctx);
            } catch (RuntimeException e) {
                call.reject("No speech recognition on this phone", "UNAVAILABLE");
                return;
            }
            recognizer = r;
            r.setRecognitionListener(new Listener(r));
            Intent intent = request(null);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.getPackageName());
            try {
                r.startListening(intent);
            } catch (RuntimeException e) {
                end();
                call.reject("No speech recognition on this phone", "UNAVAILABLE");
                return;
            }
            call.resolve();
        });
    }

    /** Stops listening and lets the recognizer give what it heard ({@code result} follows). */
    @PluginMethod
    public void stop(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active screen", "UNAVAILABLE");
            return;
        }
        activity.runOnUiThread(() -> {
            if (recognizer != null) recognizer.stopListening();
            call.resolve();
        });
    }

    /** Stops listening and drops what was heard. */
    @PluginMethod
    public void cancel(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active screen", "UNAVAILABLE");
            return;
        }
        activity.runOnUiThread(() -> {
            end();
            call.resolve();
        });
    }

    /** Main thread. */
    private void end() {
        if (recognizer == null) return;
        try {
            recognizer.cancel();
            recognizer.destroy();
        } catch (RuntimeException ignored) {
            // Already gone.
        }
        recognizer = null;
    }

    @Override
    protected void handleOnPause() {
        // The app leaves the screen: the microphone is let go of at once.
        if (recognizer != null) {
            end();
            JSObject e = new JSObject();
            e.put("code", "aborted");
            notifyListeners("error", e);
        }
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        end();
        super.handleOnDestroy();
    }

    private static String first(Bundle results) {
        if (results == null) return "";
        ArrayList<String> found = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return found != null && !found.isEmpty() && found.get(0) != null ? found.get(0) : "";
    }

    /** One listening; ignores calls once a newer one has started. */
    private final class Listener implements RecognitionListener {
        private final SpeechRecognizer owner;

        Listener(SpeechRecognizer owner) {
            this.owner = owner;
        }

        private boolean current() {
            return recognizer == owner;
        }

        @Override
        public void onReadyForSpeech(Bundle params) {
            if (current()) notifyListeners("ready", new JSObject());
        }

        @Override
        public void onBeginningOfSpeech() {}

        @Override
        public void onRmsChanged(float rmsdB) {
            if (!current()) return;
            long now = SystemClock.uptimeMillis();
            if (now - lastLevel < 80) return;
            lastLevel = now;
            // About -2 dB in silence to 10 dB for loud speech.
            double level = Math.max(0, Math.min(1, (rmsdB + 2) / 12.0));
            JSObject e = new JSObject();
            e.put("level", level);
            notifyListeners("level", e);
        }

        @Override
        public void onBufferReceived(byte[] buffer) {}

        @Override
        public void onEndOfSpeech() {}

        @Override
        public void onError(int error) {
            if (!current()) return;
            end();
            JSObject e = new JSObject();
            switch (error) {
                case SpeechRecognizer.ERROR_NO_MATCH:
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                    e.put("code", "no-speech");
                    break;
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                    e.put("code", "not-allowed");
                    break;
                case SpeechRecognizer.ERROR_NETWORK:
                case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                    e.put("code", "network");
                    break;
                default:
                    e.put("code", "other");
            }
            notifyListeners("error", e);
        }

        @Override
        public void onResults(Bundle results) {
            if (!current()) return;
            String text = first(results);
            end();
            JSObject e = new JSObject();
            e.put("text", text);
            notifyListeners("result", e);
        }

        @Override
        public void onPartialResults(Bundle partialResults) {
            if (!current()) return;
            JSObject e = new JSObject();
            e.put("text", first(partialResults));
            notifyListeners("partial", e);
        }

        @Override
        public void onEvent(int eventType, Bundle params) {}
    }

    // ----- The system's speech screen -----

    /** Opens the speech screen; resolves with {@code text} (empty when nothing was said or it was cancelled). */
    @PluginMethod
    public void listen(PluginCall call) {
        try {
            startActivityForResult(call, request(call.getString("prompt")), "heard");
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
