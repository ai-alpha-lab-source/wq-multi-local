// Generates the Capacitor Android project and adds WAKE_LOCK + launcher icons
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const androidDir = path.join(mobileDir, 'android');

if (!fs.existsSync(androidDir)) {
  execSync('npx cap add android', { cwd: mobileDir, stdio: 'inherit' });
}

const variablesPath = path.join(androidDir, 'variables.gradle');
if (fs.existsSync(variablesPath)) {
  let vars = fs.readFileSync(variablesPath, 'utf-8');
  vars = vars.replace(/minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 23');
  vars = vars.replace(/compileSdkVersion\s*=\s*\d+/, 'compileSdkVersion = 35');
  vars = vars.replace(/targetSdkVersion\s*=\s*\d+/, 'targetSdkVersion = 35');
  fs.writeFileSync(variablesPath, vars);
}

const gradlePropsPath = path.join(androidDir, 'gradle.properties');
if (fs.existsSync(gradlePropsPath)) {
  let props = fs.readFileSync(gradlePropsPath, 'utf-8');
  if (!props.includes('android.suppressUnsupportedCompileSdk')) {
    props += '\nandroid.suppressUnsupportedCompileSdk=35\n';
    fs.writeFileSync(gradlePropsPath, props);
  }
}

const appBuildGradlePath = path.join(androidDir, 'app', 'build.gradle');
if (fs.existsSync(appBuildGradlePath)) {
  let appGradle = fs.readFileSync(appBuildGradlePath, 'utf-8');
  if (!appGradle.includes('com.squareup.okhttp3:okhttp')) {
    appGradle += `\ndependencies {\n    implementation 'com.squareup.okhttp3:okhttp:4.12.0'\n}\n`;
    fs.writeFileSync(appBuildGradlePath, appGradle);
  }
}

const javaPkgDir = path.join(androidDir, 'app', 'src', 'main', 'java', 'com', 'wqmulti', 'agent');
fs.mkdirSync(javaPkgDir, { recursive: true });

fs.writeFileSync(
  path.join(javaPkgDir, 'DirectHttpPlugin.java'),
  `package com.wqmulti.agent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.CookieJar;
import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

@CapacitorPlugin(name = "DirectHttp")
public class DirectHttpPlugin extends Plugin {

    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    private final ExecutorService executor = Executors.newCachedThreadPool();

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        executor.shutdownNow();
    }

    @PluginMethod
    public void request(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing url");
            return;
        }
        final String method = call.getString("method", "GET").toUpperCase();
        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final String bodyStr = call.getString("data", null);

        executor.submit(() -> {
            try {
                Request.Builder builder = new Request.Builder().url(url);
                String contentType = "application/json; charset=utf-8";

                if (reqHeaders != null) {
                    Iterator<String> keys = reqHeaders.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = reqHeaders.getString(key, null);
                        if (key != null && value != null) {
                            builder.header(key, value);
                            if ("content-type".equalsIgnoreCase(key)) {
                                contentType = value;
                            }
                        }
                    }
                }

                boolean hasBodyMethod = "POST".equals(method) || "PUT".equals(method) || "PATCH".equals(method);
                if (hasBodyMethod) {
                    byte[] bytes = bodyStr != null ? bodyStr.getBytes(StandardCharsets.UTF_8) : new byte[0];
                    MediaType mt = MediaType.parse(contentType);
                    builder.method(method, RequestBody.create(bytes, mt));
                } else if ("DELETE".equals(method) && bodyStr != null) {
                    MediaType mt = MediaType.parse(contentType);
                    builder.delete(RequestBody.create(bodyStr.getBytes(StandardCharsets.UTF_8), mt));
                } else {
                    builder.method(method, null);
                }

                try (Response response = CLIENT.newCall(builder.build()).execute()) {
                    JSObject outHeaders = new JSObject();
                    Headers respHeaders = response.headers();
                    for (int i = 0; i < respHeaders.size(); i++) {
                        String name = respHeaders.name(i);
                        String val = respHeaders.value(i);
                        String existing = outHeaders.getString(name, null);
                        outHeaders.put(name, existing != null ? existing + ", " + val : val);
                    }

                    ResponseBody respBody = response.body();
                    String respText = respBody != null ? respBody.string() : "";

                    JSObject out = new JSObject();
                    out.put("status", response.code());
                    out.put("url", response.request().url().toString());
                    out.put("headers", outHeaders);
                    out.put("data", respText);
                    call.resolve(out);
                }
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName(), e);
            }
        });
    }
}
`
);

fs.writeFileSync(
  path.join(javaPkgDir, 'SimulationForegroundService.java'),
  `package com.wqmulti.agent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

public class SimulationForegroundService extends Service {

    public static final String CHANNEL_ID = "wq_bg_simulation_channel";
    public static final String ACTION_START = "com.wqmulti.agent.START_BG";
    public static final String ACTION_STOP = "com.wqmulti.agent.STOP_BG";
    private static final int NOTIF_ID = 7401;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            releaseLocks();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
            stopSelf();
            return START_NOT_STICKY;
        }

        String title = intent != null && intent.getStringExtra("title") != null
            ? intent.getStringExtra("title")
            : "WQ Agent Running";
        String text = intent != null && intent.getStringExtra("text") != null
            ? intent.getStringExtra("text")
            : "Simulations active in background (stops if internet turns off)";

        ensureChannel();
        Notification notification = buildNotification(title, text);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID, notification);
        }
        acquireLocks();
        return START_STICKY;
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "WQ Background Simulation",
                    NotificationManager.IMPORTANCE_LOW
                );
                ch.setDescription("Keeps Brain simulations alive while tablet screen is locked.");
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String title, String text) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT
            | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        return nb
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(getApplicationInfo().icon)
            .setOngoing(true)
            .setContentIntent(pi)
            .build();
    }

    private void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getApplicationContext().getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "wqmulti:bg_cpu");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
            }
        } catch (Exception ignored) {}

        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(mode, "wqmulti:bg_wifi");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        super.onDestroy();
    }
}
`
);

fs.writeFileSync(
  path.join(javaPkgDir, 'BackgroundPlugin.java'),
  `package com.wqmulti.agent;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(
    name = "Background",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class BackgroundPlugin extends Plugin {

    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(2);
    private ConnectivityManager.NetworkCallback networkCallback;
    private volatile boolean serviceRunning = false;
    private volatile boolean batteryPrompted = false;
    private volatile Boolean lastConnected = null;

    @Override
    public void load() {
        super.load();
        registerNetworkMonitor();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        keepWebViewTimersAlive();
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        keepWebViewTimersAlive();
    }

    @Override
    protected void handleOnDestroy() {
        unregisterNetworkMonitor();
        scheduler.shutdownNow();
        super.handleOnDestroy();
    }

    private void keepWebViewTimersAlive() {
        if (!serviceRunning || getBridge() == null) return;
        WebView wv = getBridge().getWebView();
        if (wv != null) {
            wv.post(wv::resumeTimers);
        }
    }

    private boolean checkNetworkConnected() {
        ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Network active = cm.getActiveNetwork();
            if (active == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            return caps != null
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        }
        android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
        return ni != null && ni.isConnected();
    }

    private void emitNetworkState(boolean connected) {
        if (lastConnected != null && lastConnected == connected) return;
        lastConnected = connected;
        JSObject ret = new JSObject();
        ret.put("connected", connected);
        notifyListeners("networkChanged", ret, true);
    }

    private void registerNetworkMonitor() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.N || networkCallback != null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    emitNetworkState(checkNetworkConnected());
                }

                @Override
                public void onLost(Network network) {
                    emitNetworkState(checkNetworkConnected());
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    boolean ok = caps != null
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                    emitNetworkState(ok);
                }
            };
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception ignored) {}
    }

    private void unregisterNetworkMonitor() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null && networkCallback != null) {
                cm.unregisterNetworkCallback(networkCallback);
                networkCallback = null;
            }
        } catch (Exception ignored) {}
    }

    private boolean isBatteryIgnored() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    private void maybePromptBatteryOptimization() {
        if (batteryPrompted || Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isBatteryIgnored()) return;
        batteryPrompted = true;
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
            return;
        }
        maybePromptBatteryOptimization();
        JSObject out = new JSObject();
        out.put("notifications", true);
        out.put("batteryOptimizationIgnored", isBatteryIgnored());
        call.resolve(out);
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        maybePromptBatteryOptimization();
        JSObject out = new JSObject();
        out.put("notifications", getPermissionState("notifications") == PermissionState.GRANTED);
        out.put("batteryOptimizationIgnored", isBatteryIgnored());
        call.resolve(out);
    }

    @PluginMethod
    public void startService(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, SimulationForegroundService.class);
        intent.setAction(SimulationForegroundService.ACTION_START);
        if (call.hasOption("title")) intent.putExtra("title", call.getString("title"));
        if (call.hasOption("text")) intent.putExtra("text", call.getString("text"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.startForegroundService(intent);
        } else {
            ctx.startService(intent);
        }
        serviceRunning = true;
        keepWebViewTimersAlive();
        call.resolve();
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        serviceRunning = false;
        Context ctx = getContext();
        Intent intent = new Intent(ctx, SimulationForegroundService.class);
        intent.setAction(SimulationForegroundService.ACTION_STOP);
        try {
            ctx.startService(intent);
        } catch (Exception e) {
            ctx.stopService(new Intent(ctx, SimulationForegroundService.class));
        }
        call.resolve();
    }

    @PluginMethod
    public void isOnline(PluginCall call) {
        JSObject out = new JSObject();
        out.put("connected", checkNetworkConnected());
        call.resolve(out);
    }

    @PluginMethod
    public void sleep(PluginCall call) {
        long ms = Math.max(1L, call.getInt("ms", 1000));
        scheduler.schedule(() -> call.resolve(), ms, TimeUnit.MILLISECONDS);
    }

    @PluginMethod
    public void kvGetAll(PluginCall call) {
        android.content.SharedPreferences prefs = getContext().getSharedPreferences("wq_tablet_persist", Context.MODE_PRIVATE);
        JSObject data = new JSObject();
        for (java.util.Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            if (entry.getValue() instanceof String) {
                data.put(entry.getKey(), (String) entry.getValue());
            }
        }
        JSObject out = new JSObject();
        out.put("data", data);
        call.resolve(out);
    }

    @PluginMethod
    public void kvSet(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || value == null) {
            call.reject("Missing key or value");
            return;
        }
        getContext().getSharedPreferences("wq_tablet_persist", Context.MODE_PRIVATE)
            .edit()
            .putString(key, value)
            .apply();
        call.resolve();
    }

    @PluginMethod
    public void kvDelete(PluginCall call) {
        String key = call.getString("key");
        if (key == null) {
            call.reject("Missing key");
            return;
        }
        getContext().getSharedPreferences("wq_tablet_persist", Context.MODE_PRIVATE)
            .edit()
            .remove(key)
            .apply();
        call.resolve();
    }
}
`
);

fs.writeFileSync(
  path.join(javaPkgDir, 'MainActivity.java'),
  `package com.wqmulti.agent;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DirectHttpPlugin.class);
        registerPlugin(BackgroundPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`
);

const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf-8');
  const requiredPermissions = [
    'android.permission.WAKE_LOCK',
    'android.permission.ACCESS_WIFI_STATE',
    'android.permission.CHANGE_WIFI_STATE',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'
  ];
  const missingTags = requiredPermissions
    .filter(p => !manifest.includes(p))
    .map(p => `    <uses-permission android:name="${p}" />`)
    .join('\n');
  if (missingTags) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      `<uses-permission android:name="android.permission.INTERNET" />\n${missingTags}`
    );
  }
  if (!manifest.includes('SimulationForegroundService')) {
    manifest = manifest.replace(
      '</application>',
      `    <service\n            android:name=".SimulationForegroundService"\n            android:enabled="true"\n            android:exported="false"\n            android:foregroundServiceType="dataSync" />\n    </application>`
    );
  }
  fs.writeFileSync(manifestPath, manifest);
}

const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
const icon192 = path.join(mobileDir, 'www', 'icon-192.png');
const icon512 = path.join(mobileDir, 'www', 'icon-512.png');
if (fs.existsSync(icon192) && fs.existsSync(icon512)) {
  for (const folder of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
    const dir = path.join(resDir, folder);
    if (!fs.existsSync(dir)) continue;
    const src = folder.includes('xx') ? icon512 : icon192;
    fs.copyFileSync(src, path.join(dir, 'ic_launcher.png'));
    fs.copyFileSync(src, path.join(dir, 'ic_launcher_round.png'));
    fs.copyFileSync(src, path.join(dir, 'ic_launcher_foreground.png'));
  }
}

execSync('npx cap sync android', { cwd: mobileDir, stdio: 'inherit' });
console.log('Capacitor Android project ready in mobile/android/');
