// Append inside the existing Game HTTPS site. Expose only published release URLs.
export function apkIngress(root='/srv/moongame-apk') {
  if(!/^\/[a-zA-Z0-9_/-]+$/.test(root)||root.includes('..'))throw new Error('E_APK_INGRESS');
  const releasePaths = ['alpha', 'player'].map((lane) =>
    `${lane}/(latest\\.json|latest\\.apk|[1-9][0-9]*-[a-f0-9]{7,40}/void-dominion-${lane}\\.apk)`,
  ).join('|');
  return `
    # BEGIN MOONGAME APK DISTRIBUTION
    handle_path /downloads/android/* {
        header {
            Access-Control-Allow-Origin "*"
            X-Content-Type-Options "nosniff"
            Cache-Control "no-store"
        }
        @release path_regexp apkRelease ^/(${releasePaths})$
        handle @release {
            @alias path_regexp apkAlias ^/(alpha|player)/(latest\\.json|latest\\.apk)$
            rewrite @alias /{re.apkAlias.1}/current/{re.apkAlias.2}
            @apk path *.apk
            header @apk Content-Type application/vnd.android.package-archive
            header @apk Content-Disposition "attachment; filename=Averion-Galactic-War.apk"
            file_server {
                root ${root}
            }
        }
        handle {
            respond 404
        }
    }
    # END MOONGAME APK DISTRIBUTION
`;
}
