import { WEB_AD_CONSENT_REVISION } from '../../packages/protocol/src/webAdConsent';
import { PLAYER_BUILD } from './playerBuild';

export const webAdConsentAvailable = (): boolean =>
  PLAYER_BUILD && location.origin === 'https://playaverion.com' && window.top === window;

export async function requestWebAdConsent(token: string, granted?: boolean): Promise<boolean | null> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const options: RequestInit = {
    cache: 'no-store', credentials: 'omit', headers, redirect: 'error', signal: AbortSignal.timeout(5000),
  };
  if (granted !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.method = 'POST';
    options.body = JSON.stringify({ revision: WEB_AD_CONSENT_REVISION, granted });
  }
  try {
    const response = await fetch('/auth/web-ad-consent', options);
    if (!response.ok) return null;
    const result = await response.json() as { granted?: unknown };
    return typeof result.granted === 'boolean' ? result.granted : null;
  } catch {
    return null;
  }
}
