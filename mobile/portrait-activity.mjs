// Capacitor generates MainActivity on each clean build. Existing local projects can
// already carry the fullUser setting from an earlier build.
export function portraitActivity(manifest) {
  const activity = manifest.match(/<activity(?=\s)[^>]*\sandroid:name\s*=\s*(["'])\.MainActivity\1[^>]*>/)?.[0];
  if (!activity) throw new Error('patch-android: missing .MainActivity in AndroidManifest.xml');

  const required = ['orientation', 'screenSize', 'smallestScreenSize', 'screenLayout', 'keyboardHidden'];
  const orientation = /\s+android:screenOrientation\s*=\s*(["'])[^"']*\1/;
  const config = /android:configChanges\s*=\s*(["'])([^"']*)\1/;
  const current = activity.match(config);
  const flags = new Set([...(current?.[2].split('|').filter(Boolean) ?? []), ...required]);
  const attribute = `android:configChanges="${[...flags].join('|')}"`;
  const configured = current ? activity.replace(config, attribute) : activity.replace('<activity', `<activity ${attribute}`);
  const portrait = configured.replace(orientation, '').replace('<activity', '<activity android:screenOrientation="portrait"');
  return manifest.replace(activity, portrait);
}
