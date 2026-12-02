import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const app = JSON.parse(readFileSync('capacitor.config.json', 'utf8')).appId;
if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/.test(app)) throw Error('E_APP_ID');
const dir = join('android/app/src/main/java', ...app.split('.'));
const src = readFileSync(new URL('./native/VkLoginPlugin.java', import.meta.url), 'utf8');
writeFileSync(join(dir, 'VkLoginPlugin.java'), src.replace('__APP_ID__', app));
const activity = join(dir, 'MainActivity.java');
let java = readFileSync(activity, 'utf8');
if (!java.includes('registerPlugin(VkLoginPlugin.class);')) {
  const marker = 'super.onCreate(savedInstanceState);';
  if (!java.includes(marker)) throw Error('E_VK_ACTIVITY');
  java = java.replace(marker, 'registerPlugin(VkLoginPlugin.class);\n        ' + marker);
  writeFileSync(activity, java);
}

const path = 'android/app/src/main/AndroidManifest.xml';
const manifest = readFileSync(path, 'utf8');
if (!manifest.includes('android:host="vk"')) {
  const activityStart = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/;
  if (!activityStart.test(manifest)) throw Error('E_VK_MANIFEST');
  writeFileSync(path, manifest.replace(activityStart, `$&
        <intent-filter>
            <action android:name="android.intent.action.VIEW"/>
            <category android:name="android.intent.category.DEFAULT"/>
            <category android:name="android.intent.category.BROWSABLE"/>
            <data android:scheme="averion" android:host="vk" android:path="/return"/>
        </intent-filter>`));
}
