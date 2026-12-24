package org.ncbudd.daybook;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.nio.charset.StandardCharsets;
import android.util.Base64;
import java.util.HashSet;
import java.util.Set;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import org.ncbudd.daybook.util.BoundedBody;
import org.ncbudd.daybook.util.CertificateBlocklist;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/**
 * Daybook: updates the app from Daybook's own update server (Cloudflare R2 at
 * updates.ncbudd.org), with no app store. `check` reads daybook/latest.json;
 * `install` downloads the APK it names, verifies its SHA-256 and hands it to
 * Android's package installer, which also refuses an APK not signed with the
 * key of the installed app. Only addresses under the update folder are
 * accepted, whatever the page asks for.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    static final String BASE = "https://updates.ncbudd.org/daybook/";
    static final String MANIFEST = BASE + "latest.json";
    static final long MAX_MANIFEST = 64 * 1024;
    /**
     * Daybook: the public half of the key that signs latest.json (ECDSA P-256,
     * X.509 SubjectPublicKeyInfo). The private half never leaves the publishing
     * PC (daybook-keys/update-signing-key.pem, read by scripts/daybook-publish.mjs).
     */
    static final String MANIFEST_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAElzVjTuhXsdpDd4h5Q23K7X1ItRfRZrsPvpLt673B4+x2/7IRNicNPdFs/x9Rd/i2UMoc6hjTvmmyr6GC0e1tsA==";
    private static final class VerifiedUpdate {
        final String url;
        final String sha256;
        final long versionCode;

        VerifiedUpdate(String url, String sha256, long versionCode) {
            this.url = url;
            this.sha256 = sha256;
            this.versionCode = versionCode;
        }
    }

    /** The download (url, checksum and version code) the last check found signed; install takes only that one. */
    private volatile VerifiedUpdate verified;
    private final AtomicBoolean installing = new AtomicBoolean(false);

    /** What the signature covers: these fields, one per line, as scripts/daybook-publish.mjs writes them. */
    static String signedText(long versionCode, String versionName, String url, String sha256, long size) {
        return "daybook-update-v1\n" + versionCode + "\n" + versionName + "\n" + url + "\n" + sha256.toLowerCase(Locale.ROOT) + "\n" + size;
    }

    /** What the notes' own signature covers: they are shown in the app, so nobody else may write them. */
    static String signedNotes(long versionCode, String notes) {
        return "daybook-update-notes-v1\n" + versionCode + "\n" + notes;
    }

    /** Base64 to bytes: java.util.Base64 (Android 8+, and unit tests), else Android's own. */
    private static byte[] base64(String text) {
        try {
            return java.util.Base64.getMimeDecoder().decode(text);
        } catch (NoClassDefFoundError e) {
            return android.util.Base64.decode(text, android.util.Base64.DEFAULT);
        }
    }

    /** Whether `signature` (base64 DER) is the update key's signature of `text`. */
    static boolean signedByUs(String text, String signature) {
        if (signature == null || signature.isEmpty()) return false;
        try {
            PublicKey key = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(base64(MANIFEST_KEY)));
            java.security.Signature verifier = java.security.Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(key);
            verifier.update(text.getBytes(StandardCharsets.UTF_8));
            return verifier.verify(base64(signature));
        } catch (Exception e) {
            return false;
        }
    }
    static final long MAX_APK = 200L * 1024 * 1024;

    private static final OkHttpClient CLIENT = CertificateBlocklist.guard(new OkHttpClient.Builder())
        .followRedirects(false)
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(10, TimeUnit.MINUTES)
        .build();
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** Daybook: checks on their own thread, so a check does not wait behind a download of many minutes. */
    private final ExecutorService checks = Executors.newSingleThreadExecutor();
    /** A download left this long (the install prompt cancelled) is deleted when the app starts. */
    static final long STALE_DOWNLOAD_MS = 24L * 3600 * 1000;

    @Override
    public void load() {
        File dir = new File(getContext().getCacheDir(), "updates");
        // Daybook: tens of MB in the cache; BootReceiver deletes it once the update is installed.
        io.execute(() -> deleteStaleDownloads(dir, System.currentTimeMillis()));
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
        checks.shutdownNow();
        super.handleOnDestroy();
    }

    /** Deletes the downloads in {@code dir} older than {@link #STALE_DOWNLOAD_MS}; returns how many went. */
    static int deleteStaleDownloads(File dir, long now) {
        File[] files = dir.listFiles();
        if (files == null) return 0;
        int deleted = 0;
        for (File f : files) {
            if (now - f.lastModified() > STALE_DOWNLOAD_MS && f.delete()) deleted++;
        }
        return deleted;
    }

    /** Deletes older downloaded update APKs in {@code dir}, keeping {@code keepName} if present. */
    static int deleteOldApks(File dir, String keepName) {
        File[] files = dir.listFiles();
        if (files == null) return 0;
        int deleted = 0;
        for (File f : files) {
            String name = f.getName();
            if (((name.startsWith("daybook-update-") && name.endsWith(".apk")) || name.equals("daybook-update.apk"))
                    && !name.equals(keepName) && f.delete()) {
                deleted++;
            }
        }
        return deleted;
    }

    /** The manifest's text; a body longer than {@link #MAX_MANIFEST} is refused, also one sent in chunks without a length. */
    static String readManifest(ResponseBody body) throws java.io.IOException {
        return BoundedBody.read(body, MAX_MANIFEST);
    }

    /** Whether `url` is an APK in the update folder (no other host, no tricks with the path). */
    static boolean allowed(String url) {
        if (url == null || !url.startsWith(BASE) || !url.toLowerCase(Locale.ROOT).endsWith(".apk")) return false;
        String rest = url.substring(BASE.length());
        return rest.matches("[A-Za-z0-9._-]{1,120}") && !rest.contains("..");
    }

    private long installedCode() throws PackageManager.NameNotFoundException {
        PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
    }

    private String installedName() throws PackageManager.NameNotFoundException {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName;
    }

    @PluginMethod
    public void check(PluginCall call) {
        try {
            checks.execute(() -> {
                try {
                    Request req = new Request.Builder().url(MANIFEST).header("Cache-Control", "no-cache").build();
                    try (Response res = CLIENT.newCall(req).execute()) {
                        if (!res.isSuccessful() || res.body() == null) {
                            call.reject("The update server answered " + res.code());
                            return;
                        }
                        String text;
                        try {
                            text = readManifest(res.body());
                        } catch (BoundedBody.TooLargeException e) {
                            call.reject("The update information is too large");
                            return;
                        }
                        JSONObject json = new JSONObject(text);
                        long latest = json.getLong("versionCode");
                        long installed = installedCode();
                        JSObject out = new JSObject();
                        out.put("installedCode", installed);
                        out.put("installedName", installedName());
                        out.put("versionCode", latest);
                        out.put("versionName", json.optString("versionName"));
                        String notes = json.optString("notes");
                        out.put("notes", signedByUs(signedNotes(latest, notes), json.optString("notesSignature")) ? notes : "");
                        out.put("url", json.optString("url"));
                        out.put("sha256", json.optString("sha256"));
                        out.put("size", json.optLong("size"));
                        // Daybook: only an update whose details carry our signature is offered.
                        String url = json.optString("url");
                        String sha = json.optString("sha256");
                        boolean signed = signedByUs(signedText(latest, json.optString("versionName"), url, sha, json.optLong("size")), json.optString("signature"));
                        out.put("signed", signed);
                        out.put("available", latest > installed && allowed(url) && signed);
                        // What this check found, signed or not: an earlier check's download is not kept as verified.
                        verified = signed ? new VerifiedUpdate(url, sha.toLowerCase(Locale.ROOT), latest) : null;
                        call.resolve(out);
                    }
                } catch (Exception e) {
                    // The detail (an unknown host, a timeout) stays in the log; the app shows a plain sentence.
                    android.util.Log.w("AppUpdate", "Update check failed: " + e);
                    call.reject("Couldn’t check for updates. Check your connection.");
                }
            });
        } catch (RejectedExecutionException e) {
            call.reject("Couldn’t check for updates. Check your connection.");
        }
    }

    /** SHA-256 digests of the certificates an app (installed or a downloaded archive) is signed with. */
    @SuppressWarnings("deprecation")
    private static Set<String> signers(PackageInfo info) throws Exception {
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // An archive's signing info can come back empty: then the older field, filled by checkArchive, is what there is.
            if (info.signingInfo == null) sigs = info.signatures;
            else sigs = info.signingInfo.hasMultipleSigners() ? info.signingInfo.getApkContentsSigners() : info.signingInfo.getSigningCertificateHistory();
        } else {
            sigs = info.signatures;
        }
        Set<String> out = new HashSet<>();
        if (sigs == null) return out;
        for (Signature sig : sigs) {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(sig.toByteArray());
            StringBuilder hex = new StringBuilder();
            for (byte b : d) hex.append(String.format("%02x", b));
            out.add(hex.toString());
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private static int signatureFlags() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    /**
     * Before Android is asked to install a download: it must be Daybook itself
     * (same package), signed by the same key as this copy, and newer. The
     * checksum from latest.json only shows the download is whole; this shows
     * it is ours, whatever the update server or the network handed over.
     */
    private void checkArchive(File apk) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        String own = getContext().getPackageName();
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getPath(), signatureFlags());
        if (archive == null || !own.equals(archive.packageName)) throw new SecurityException("The download is not Daybook; nothing was installed");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && archive.signingInfo == null) {
            // No signing info for the archive: ask for the older signatures field. Still empty: the check below refuses.
            @SuppressWarnings("deprecation")
            PackageInfo legacy = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNATURES);
            if (legacy != null && own.equals(legacy.packageName)) archive.signatures = legacy.signatures;
        }
        Set<String> theirs = signers(archive);
        Set<String> ours = signers(pm.getPackageInfo(own, signatureFlags()));
        if (theirs.isEmpty() || ours.isEmpty() || java.util.Collections.disjoint(theirs, ours)) throw new SecurityException("The download is not signed like this copy of Daybook; nothing was installed");
        long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? archive.getLongVersionCode() : archive.versionCode;
        if (code <= installedCode()) throw new SecurityException("The download is not newer than this copy; nothing was installed");
    }


    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url");
        String sha256 = call.getString("sha256", "");
        if (!allowed(url) || sha256 == null || !sha256.matches("[0-9a-fA-F]{64}")) {
            call.reject("Not an update of Daybook");
            return;
        }
        // Daybook: the very download the last check found signed, nothing else.
        VerifiedUpdate expected = verified;
        if (expected == null || !url.equals(expected.url) || !sha256.toLowerCase(Locale.ROOT).equals(expected.sha256)) {
            call.reject("This update was not signed by Daybook; check for updates again");
            return;
        }
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.getPackageManager().canRequestPackageInstalls()) {
            // Android asks once whether Daybook may install apps; the user comes back and taps Update again.
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                context.startActivity(settings);
            } catch (Exception ignored) {
                // No such screen: the reject below says what to do.
            }
            call.reject("Allow Daybook to install apps, then tap Update again.", "permission");
            return;
        }
        if (!installing.compareAndSet(false, true)) {
            call.reject("An update is already downloading");
            return;
        }
        try {
            io.execute(() -> {
                File dir = new File(context.getCacheDir(), "updates");
                File tmp = null;
                File apk = new File(dir, "daybook-update-" + expected.versionCode + ".apk");
                try {
                    if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("No room for the download");
                    tmp = File.createTempFile("dl-", ".tmp", dir);
                    MessageDigest digest = MessageDigest.getInstance("SHA-256");
                    try (Response res = CLIENT.newCall(new Request.Builder().url(url).build()).execute()) {
                        if (!res.isSuccessful() || res.body() == null) throw new IllegalStateException("The update server answered " + res.code());
                        if (res.body().contentLength() > MAX_APK) throw new IllegalStateException("The update is too large");
                        long total = 0;
                        try (InputStream in = res.body().byteStream(); OutputStream out = new FileOutputStream(tmp)) {
                            byte[] buf = new byte[64 * 1024];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                total += n;
                                if (total > MAX_APK) throw new IllegalStateException("The update is too large");
                                digest.update(buf, 0, n);
                                out.write(buf, 0, n);
                            }
                        }
                    }
                    StringBuilder hex = new StringBuilder();
                    for (byte b : digest.digest()) hex.append(String.format("%02x", b));
                    if (!hex.toString().equalsIgnoreCase(sha256)) {
                        throw new SecurityException("The download does not match the update; nothing was installed");
                    }
                    checkArchive(tmp);
                    // Android 10+ silently drops an activity started from the background: the user has left the app.
                    if (getBridge() != null && !getBridge().getApp().isActive()) throw new IllegalStateException("Open Daybook and tap Update again.");
                    deleteOldApks(dir, apk.getName());
                    if (apk.exists() && !apk.delete()) throw new IllegalStateException("The update could not be prepared");
                    if (!tmp.renameTo(apk)) throw new IllegalStateException("The update could not be prepared");
                    tmp = null;
                    Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".updates", apk);
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(uri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(intent);
                    call.resolve();
                } catch (Exception e) {
                    if (tmp != null) {
                        //noinspection ResultOfMethodCallIgnored
                        tmp.delete();
                    }
                    call.reject(e.getMessage() != null ? e.getMessage() : "The update could not be installed");
                } finally {
                    installing.set(false);
                }
            });
        } catch (RuntimeException e) {
            installing.set(false);
            call.reject("The update could not be started");
        }
    }
}
