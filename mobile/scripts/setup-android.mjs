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
