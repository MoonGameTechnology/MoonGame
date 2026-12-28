import { apkOfferShown } from '../../decisions/apkOffer';
import { currentBuild, DOWNLOAD_ROOT } from './updater';

// The same build can serve an independent world. Keep both offers inert until the
// page matches the APK's server, including protocol and port. RuStore omits them.
export function initApkSite(): void {
  const welcomeApk = document.getElementById('capk');
  const hubApk = document.getElementById('hub-android');
  if (apkOfferShown({
    pageOrigin: location.origin,
    downloadOrigin: new URL(DOWNLOAD_ROOT).origin,
    insideApk: currentBuild() !== null,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
  })) {
    for (const id of ['capk', 'hub-android-download', 'hub-android-qr']) {
      document.getElementById(id)?.setAttribute('href', `${DOWNLOAD_ROOT}/player/latest.apk`);
    }
    if (welcomeApk) welcomeApk.hidden = false;
    if (hubApk) hubApk.hidden = false;
  } else {
    welcomeApk?.remove();
    hubApk?.remove();
  }
}
