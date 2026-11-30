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
  path.join(javaPkgDir, 'MainActivity.java'),
  `package com.wqmulti.agent;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DirectHttpPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`
);

const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf-8');
  if (!manifest.includes('android.permission.WAKE_LOCK')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.WAKE_LOCK" />'
    );
    fs.writeFileSync(manifestPath, manifest);
  }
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
