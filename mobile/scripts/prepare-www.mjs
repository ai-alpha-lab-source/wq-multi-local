// Copies public/ into mobile/www/, bundles mobile-bridge.js, stamps ota-version.json, and injects bundle into index.html
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(mobileDir, '..');
const publicDir = path.join(rootDir, 'public');
const wwwDir = path.join(mobileDir, 'www');
const mobilePkg = JSON.parse(fs.readFileSync(path.join(mobileDir, 'package.json'), 'utf-8'));

const otaVersion = process.env.OTA_VERSION
  || (process.env.GITHUB_RUN_NUMBER
    ? `${mobilePkg.version.split('.')[0]}.${mobilePkg.version.split('.')[1]}.${process.env.GITHUB_RUN_NUMBER}`
    : `${mobilePkg.version}-local`);

fs.rmSync(wwwDir, { recursive: true, force: true });
fs.mkdirSync(wwwDir, { recursive: true });

for (const file of fs.readdirSync(publicDir)) {
  if (file === 'sw.js') continue; // Service worker not needed inside native APK
  fs.copyFileSync(path.join(publicDir, file), path.join(wwwDir, file));
}

fs.writeFileSync(
  path.join(wwwDir, 'ota-version.json'),
  JSON.stringify({
    version: otaVersion,
    commit: process.env.GITHUB_SHA ? process.env.GITHUB_SHA.slice(0, 7) : 'local',
    builtAt: new Date().toISOString()
  }, null, 2)
);

await esbuild.build({
  entryPoints: [path.join(mobileDir, 'src', 'mobile-bridge.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  define: {
    __OWNER_TG_BOT_TOKEN__: JSON.stringify(process.env.OWNER_TG_BOT_TOKEN || ''),
    __OWNER_TG_CHAT_ID__: JSON.stringify(process.env.OWNER_TG_CHAT_ID || ''),
    __ACCESS_GIST_ID__: JSON.stringify(process.env.ACCESS_GIST_ID || 'd331682d46b21c851b84ff903d624e1d')
  },
  outfile: path.join(wwwDir, 'mobile-bundle.js')
});

const indexPath = path.join(wwwDir, 'index.html');
let html = fs.readFileSync(indexPath, 'utf-8');
html = html.replace(
  '<script src="app.js"></script>',
  '<script src="mobile-bundle.js"></script>\n  <script src="app.js"></script>'
);
fs.writeFileSync(indexPath, html);
console.log(`Built standalone tablet web bundle in mobile/www/ (version ${otaVersion})`);
