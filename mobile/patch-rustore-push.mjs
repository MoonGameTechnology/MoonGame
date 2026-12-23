// The store edition uses its own console project. The site player APK can discover its public project ID at launch.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const project = process.env.RUSTORE_PUSH_PROJECT_ID ?? '';
const appId = JSON.parse(readFileSync(join(root, 'capacitor.config.json'))).appId;
if (project || appId === 'com.voiddominion.player') {
  if (project && !/^[a-zA-Z0-9_-]{1,128}$/.test(project)) throw Error('E_PUSH_PROJECT');
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/.test(appId)) throw Error('E_PUSH_PACKAGE');
  const origin = JSON.parse(readFileSync(join(root, 'distribution.json'))).origin;
  if (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin) throw Error('E_PUSH_ORIGIN');
  const main = join(root, 'android/app/src/main');
  const java = join(main, 'java', ...appId.split('.'));
  function insert(file, needle, replacement, marker) {
    const source = readFileSync(file, 'utf8');
    if (source.includes(marker)) return;
    if (!source.includes(needle)) throw Error('E_PUSH_PATCH: ' + file);
    writeFileSync(file, source.replace(needle, replacement));
  }
  const metadata = join(root, 'android/gradle/verification-metadata.xml');
  const approved = readFileSync(join(root, 'native/rustore-verification.xml'));
  if (existsSync(metadata) && !readFileSync(metadata).equals(approved)) throw Error('E_PUSH_VERIFICATION_METADATA');
  writeFileSync(metadata, approved);
  const repo = 'https://nexus-external.rustore.ru/repository/maven-rustore-exposed/';
  const marker = 'allprojects {\n    repositories {';
  insert(join(root, 'android/build.gradle'), marker,
    marker + `\n        maven { url = uri('${repo}'); content { includeGroup 'ru.rustore.sdk' }; metadataSources { mavenPom(); ignoreGradleMetadataRedirection() } }`, repo);
  const gradle = join(root, 'android/app/build.gradle');
  const sdk = "implementation 'ru.rustore.sdk:pushclient:7.6.1'";
  insert(gradle, 'dependencies {', 'dependencies {\n    ' + sdk, sdk);
  const manifest = join(main, 'AndroidManifest.xml');
  const appMatch = readFileSync(manifest, 'utf8').match(/<application\b[^>]*>/);
  if (!appMatch || (/android:name=/.test(appMatch[0]) && !appMatch[0].includes('.AverionPushApp')))
    throw Error('E_PUSH_APPLICATION');
  // This patch owns the tools:node marker even when no other SDK edits the manifest.
  insert(manifest, '<manifest', '<manifest xmlns:tools="http://schemas.android.com/tools"', 'xmlns:tools=');
  insert(manifest, appMatch[0], appMatch[0].replace('<application', '<application android:name=".AverionPushApp"'),
    'android:name=".AverionPushApp"');
  insert(manifest, '</application>', `
        <provider android:name="ru.rustore.sdk.pushclient.provider.RuStorePushClientInitProvider"
            android:authorities="\${applicationId}.rustorepushclientinitprovider" tools:node="remove" />
        <service android:name=".AverionMessagingService" android:exported="true">
            <intent-filter><action android:name="ru.rustore.sdk.pushclient.MESSAGING_EVENT" /></intent-filter>
        </service>
    </application>`, '.AverionMessagingService');
  insert(join(java, 'MainActivity.java'), 'super.onCreate(savedInstanceState);',
    'registerPlugin(AverionPushPlugin.class);\n        super.onCreate(savedInstanceState);', 'registerPlugin(AverionPushPlugin.class)');
  for (const name of ['AverionPushApp', 'AverionPushPlugin', 'AverionMessagingService']) {
    const code = readFileSync(join(root, 'native', name + '.java'), 'utf8');
    writeFileSync(join(java, name + '.java'), code.replaceAll('__APP_ID__', appId)
      .replaceAll('__PROJECT_ID__', project).replaceAll('__PUSH_ORIGIN__', origin));
  }
}
