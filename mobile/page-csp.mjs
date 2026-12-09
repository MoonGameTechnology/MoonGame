// CSP for the page the APK packages (mobile/www/index.html).
//
// On the web the game host and the Cloudflare copy send the policy as a header
// (packages/server/src/securityHeaders.ts, scripts/siteHeaders.mjs). WebView serves the
// APK page from local files, and those get no headers, so the APK ran with no policy at
// all: one missed esc() there meant a foreign script with the session token in
// localStorage and the VoidNative bridge in reach (UI audit 2026-12-09, finding 1).
//
// The policy is the site's one (`pagePolicy`), delivered as a <meta> tag. A meta policy
// ignores `frame-ancestors`, so that directive is dropped to keep the console clean; a
// WebView page is never framed anyway. Script and style hashes are taken from the page
// itself, so the tag must be written AFTER the last edit of the inline blocks: each step
// that edits the page (inject-build.mjs, prepare-rustore.mjs) calls withPageCsp() last.
// A second call replaces the first tag, so the order of those steps does not matter.
//
// Capacitor's own bridge is not blocked: it arrives as a document-start script, or, on an
// old WebView, inline right after <head>, before this tag, where a meta policy does not
// reach.
import { pagePolicy } from '../scripts/siteHeaders.mjs';

const META_RE = /<meta http-equiv="Content-Security-Policy" content="[^"]*">\n?/g;
const CHARSET = '<meta charset="utf-8">';

/** The meta policy: the site's policy without `frame-ancestors`, which a meta tag ignores. */
export function metaPolicy(html) {
  return pagePolicy(html)
    .split('; ')
    .filter((d) => !d.startsWith('frame-ancestors'))
    .join('; ');
}

/** `html` with one CSP meta tag right after the charset, hashed over the page as it is now. */
export function withPageCsp(html) {
  const page = html.replace(META_RE, '');
  if (!page.includes(CHARSET))
    throw new Error('page-csp: no <meta charset="utf-8"> to anchor the policy');
  const tag = `<meta http-equiv="Content-Security-Policy" content="${metaPolicy(page)}">`;
  return page.replace(CHARSET, `${CHARSET}\n${tag}`);
}
