// Apply the APK's portrait policy after Capacitor generates or syncs the Android project.
import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { portraitActivity } from './portrait-activity.mjs';
import { darkSystemBars, fullscreenPage, nightWindowBackground } from './system-bars.mjs';

// Capacitor sync preserves local Gradle edits from earlier builds.
const gradle = readFileSync(new URL('./android/app/build.gradle', import.meta.url), 'utf8');
if (/mytarget-sdk|mytracker-sdk/i.test(gradle)) throw Error('E_REGENERATE_ANDROID_PROJECT');

const manifest = fileURLToPath(new URL('./android/app/src/main/AndroidManifest.xml', import.meta.url));
writeFileSync(manifest, portraitActivity(readFileSync(manifest, 'utf8')));

// Keep the WebView between the system bars instead of under them (system-bars.mjs). The
// page copy, the runtime config and the theme are the ones `cap sync` already put into the
// generated project, so every lane (dev, player, RuStore) gets the same fix.
const generated = (path) => fileURLToPath(new URL(`./android/app/src/main/${path}`, import.meta.url));
for (const [path, patch] of [
  ['assets/public/index.html', fullscreenPage],
  ['assets/capacitor.config.json', darkSystemBars],
  ['res/values/styles.xml', nightWindowBackground],
]) {
  const file = generated(path);
  writeFileSync(file, patch(readFileSync(file, 'utf8')));
}
// External script keeps the packaged page's inline CSP hashes intact.
const resumeScript = 'fullscreen-resume.js';
copyFileSync(new URL('./native/' + resumeScript, import.meta.url), generated('assets/public/' + resumeScript));
console.log('patch-android: fullscreen with system-bar insets handled by Capacitor');

// Room constructs WorkManager's generated database through reflection at process startup.
// Keep its no-argument constructor in optimized release APKs.
const proguard = fileURLToPath(new URL('./android/app/proguard-rules.pro', import.meta.url));
const databaseRule = '-keep class androidx.work.impl.WorkDatabase_Impl { public <init>(); }';
if (!readFileSync(proguard, 'utf8').includes(databaseRule)) {
  appendFileSync(proguard, '\n' + databaseRule + '\n');
}
