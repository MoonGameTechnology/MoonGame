import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = new URL('./', import.meta.url);
const id = JSON.parse(readFileSync(new URL('capacitor.config.json', root), 'utf8')).appId;
if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/.test(id)) throw Error('E_APP_ID');
const dir = join('android/app/src/main/java', ...id.split('.'));
const activity = join(dir, 'MainActivity.java'),
  gradle = 'android/app/build.gradle';
let java = readFileSync(activity, 'utf8');
const registration = 'registerPlugin(ChatTranslationPlugin.class);';
if (!java.includes(registration)) {
  if (!java.includes('super.onCreate(savedInstanceState);')) throw Error('E_TRANSLATOR_ACTIVITY');
  java = java.replace(
    'super.onCreate(savedInstanceState);',
    registration + '\n        super.onCreate(savedInstanceState);',
  );
  writeFileSync(activity, java);
}
writeFileSync(
  join(dir, 'ChatTranslationPlugin.java'),
  readFileSync(new URL('native/ChatTranslationPlugin.java', root), 'utf8').replace(
    '__APP_ID__',
    id,
  ),
);
writeFileSync(
  'android/app/src/main/assets/public/powered-by-google-translate.png',
  readFileSync(new URL('native/powered-by-google-translate.png', root)),
);
const config = readFileSync(gradle, 'utf8');
if (!config.includes('com.google.mlkit:translate:'))
  writeFileSync(
    gradle,
    config +
      "\ndependencies {\n    implementation 'com.google.mlkit:translate:17.0.3'\n    implementation 'com.google.mlkit:language-id:17.0.6'\n}\n",
  );
