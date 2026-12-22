package org.ncbudd.daybook;

import android.Manifest;
import android.annotation.SuppressLint;
import android.os.Build;
import android.os.SystemClock;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.ncbudd.daybook.util.BoundedBody;
import org.ncbudd.daybook.util.LocalNetwork;
import org.ncbudd.daybook.util.NoCredentials;

/**
 * Minimal HTTP client for WebDAV/CalDAV.
 *
 * HttpURLConnection (and therefore CapacitorHttp) only accepts the classic
 * HTTP verbs, while CalDAV needs PROPFIND, REPORT, MKCALENDAR and PROPPATCH.
 * OkHttp accepts any method. Redirects are not followed so the web layer can
 * re-issue the request itself without losing the Authorization header.
 * Over plain http an Authorization header goes only to a server on the
 * private network (CleartextPassword, built into DavHttpClient).
 *
 * From Android 17 on the user has to allow an app to reach the local network,
 * where many CalDAV servers are. The first request to one asks; those made
 * meanwhile wait for the answer. A server on the internet never asks.
 */
@SuppressLint("InlinedApi") // Only looked at on Android 17 and newer.
@CapacitorPlugin(name = "DavHttp", permissions = {@Permission(alias = DavHttpPlugin.LOCAL_NETWORK, strings = {Manifest.permission.ACCESS_LOCAL_NETWORK})})
public class DavHttpPlugin extends Plugin {

    static final String LOCAL_NETWORK = "localNetwork";
    /** The rejection of a request the user does not allow; the web layer says what to do (src/lib/nativeHttp.ts). */
    static final String NOT_ALLOWED = "LOCAL_NETWORK";
    /** After a refusal, syncs go on failing for this long before one asks again (the system itself stops asking after the second). */
    private static final long ASK_AGAIN_MS = 10 * 60_000L;

    /** Requests that wait for the user's answer, besides the one that asked. Guarded by itself. */
    private final List<PluginCall> waiting = new ArrayList<>();
    private boolean asking;
    private long refusedAt = -ASK_AGAIN_MS;

    private final ExecutorService executor = Executors.newFixedThreadPool(4);

    /** Methods OkHttp refuses to send without a body. */
    private static final Set<String> REQUIRES_BODY = new HashSet<>(Arrays.asList("POST", "PUT", "PATCH", "PROPPATCH", "REPORT", "QUERY"));

    /**
     * The whole response is handed to the web layer as one string, so a body
     * without an end would exhaust memory. Whole calendars stay far below this.
     */
    private static final long MAX_BODY_BYTES = 32L * 1024 * 1024;

    @Override
    protected void handleOnDestroy() {
        // The bridge is gone with its activity, and a new one brings a new plugin with threads
        // of its own. Requests already running finish; nothing new is taken.
        executor.shutdown();
    }

    @PluginMethod
    public void request(PluginCall call) {
        final String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        final String url = call.getString("url");
        final JSObject headers = call.getObject("headers", new JSObject());
        final String body = call.getString("body");

        if (url == null) {
            call.reject("Missing url");
            return;
        }
        // A user name and password typed into the address are not sent (OkHttp never does), nor
        // handed back in a redirect's address; the Authorization header carries them.
        final HttpUrl target = NoCredentials.parse(url);
        if (target == null) {
            call.reject("Invalid url");
            return;
        }

        try {
            executor.execute(() -> {
                try {
                    if (!mayReach(target)) {
                        askFirst(call);
                        return;
                    }
                    Request.Builder builder = new Request.Builder().url(target);
                    String contentType = null;
                    Iterator<String> keys = headers.keys();
                    while (keys.hasNext()) {
                        String name = keys.next();
                        String value = headers.getString(name);
                        if (value == null) continue;
                        if (name.equalsIgnoreCase("content-type")) contentType = value;
                        builder.header(name, value);
                    }

                    RequestBody requestBody = null;
                    boolean allowsBody = !method.equals("GET") && !method.equals("HEAD");
                    if (allowsBody && body != null) {
                        MediaType type = contentType != null ? MediaType.parse(contentType) : null;
                        requestBody = RequestBody.create(body.getBytes(StandardCharsets.UTF_8), type);
                    } else if (REQUIRES_BODY.contains(method)) {
                        requestBody = RequestBody.create(new byte[0], null);
                    }
                    builder.method(method, requestBody);

                    try (Response response = DavHttpClient.execute(builder.build())) {
                        JSObject result = new JSObject();
                        result.put("status", response.code());

                        JSObject outHeaders = new JSObject();
                        for (String name : response.headers().names()) {
                            // A header may come several times (DAV, WWW-Authenticate); joined the way fetch() does it.
                            outHeaders.put(name.toLowerCase(Locale.ROOT), String.join(", ", response.headers(name)));
                        }
                        result.put("headers", outHeaders);

                        String location = locationOf(response.request().url(), response.header("Location"));
                        if (location != null) result.put("location", location);

                        result.put("body", BoundedBody.read(response.body(), MAX_BODY_BYTES));
                        call.resolve(result);
                    }
                } catch (Exception e) {
                    call.reject(messageOf(e), e);
                }
            });
        } catch (RejectedExecutionException e) {
            call.reject(NO_MESSAGE, e);
        }
    }

    private boolean mayReach(HttpUrl target) {
        return Build.VERSION.SDK_INT < 37 || getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED || !LocalNetwork.has(target, DavHttpClient.READS.dns());
    }

    /** Asks for the local network and sends `call` after it; one question for all the requests of a sync. */
    private void askFirst(PluginCall call) {
        synchronized (waiting) {
            if (asking) {
                waiting.add(call);
                return;
            }
            // In the background there is nobody to ask.
            if (SystemClock.elapsedRealtime() - refusedAt < ASK_AGAIN_MS || !bridge.getApp().isActive()) {
                notAllowed(call);
                return;
            }
            asking = true;
        }
        bridge.executeOnMainThread(() -> requestPermissionForAlias(LOCAL_NETWORK, call, "localNetworkAnswered"));
    }

    @PermissionCallback
    private void localNetworkAnswered(PluginCall call) {
        boolean granted = getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED;
        List<PluginCall> all;
        synchronized (waiting) {
            all = new ArrayList<>(waiting);
            waiting.clear();
            asking = false;
            if (!granted) refusedAt = SystemClock.elapsedRealtime();
        }
        if (call != null) all.add(0, call);
        for (PluginCall c : all) {
            if (granted) request(c);
            else notAllowed(c);
        }
    }

    private static void notAllowed(PluginCall call) {
        call.reject("The local network is not allowed", NOT_ALLOWED);
    }

    /** A redirect's target, resolved against the request's address, without a user name and password in it; null when there is none. */
    static String locationOf(HttpUrl base, String location) {
        HttpUrl resolved = location == null ? null : NoCredentials.strip(base.resolve(location));
        return resolved == null ? null : resolved.toString();
    }

    /** What the web layer shows of a failure without a message of its own. Never a class name: R8 renames those in release builds. */
    static final String NO_MESSAGE = "request failed";

    /** The failure's own message, or {@link #NO_MESSAGE}. */
    static String messageOf(Exception e) {
        String message = e.getMessage();
        return message != null && !message.isEmpty() ? message : NO_MESSAGE;
    }
}
