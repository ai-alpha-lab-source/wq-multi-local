// Copies public/ into mobile/www/, bundles mobile-bridge.js, and injects it into index.html
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(mobileDir, '..');
const publicDir = path.join(rootDir, 'public');
const wwwDir = path.join(mobileDir, 'www');

fs.rmSync(wwwDir, { recursive: true, force: true });
fs.mkdirSync(wwwDir, { recursive: true });

for (const file of fs.readdirSync(publicDir)) {
  if (file === 'sw.js') continue; // Service worker not needed inside native APK
  fs.copyFileSync(path.join(publicDir, file), path.join(wwwDir, file));
}

await esbuild.build({
  entryPoints: [path.join(mobileDir, 'src', 'mobile-bridge.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  outfile: path.join(wwwDir, 'mobile-bundle.js')
});

const indexPath = path.join(wwwDir, 'index.html');
let html = fs.readFileSync(indexPath, 'utf-8');
html = html.replace(
  '<script src="app.js"></script>',
  '<script src="mobile-bundle.js"></script>\n  <script src="app.js"></script>'
);
fs.writeFileSync(indexPath, html);
console.log('Built standalone tablet web bundle in mobile/www/');
