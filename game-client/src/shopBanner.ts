import { t } from '../../localization/runtime';
import { requestWebAdConsent } from './webAdConsent';
import { detach } from './detach';

const bannerOrigin = 'https://ads.playaverion.com';

export function mountShopBanner(shop: HTMLElement, session: () => string | null): (open: boolean) => void {
  const controls = document.createElement('fieldset');
  controls.className = 'shop-ad-choice';
  controls.hidden = true;
  const heading = document.createElement('legend');
  heading.textContent = t('shop.ads.title');
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.autocomplete = 'off';
  label.append(input, document.createTextNode(t('shop.ads.agree')));
  const details = document.createElement('a');
  details.href = '/ad-consent.txt';
  details.target = '_blank';
  details.rel = 'noopener';
  details.textContent = t('shop.ads.details');
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  controls.append(heading, label, details, status);
  shop.append(controls);

  let generation = 0;
  let open = false;
  let removeBanner: (() => void) | undefined;
  let pendingWithdrawal: string | null = null;
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('averion-web-ad-consent');

  function showBanner(token: string): void {
    if (removeBanner) return;
    const frame = document.createElement('iframe');
    frame.title = 'VK';
    frame.className = 'shop-inpage';
    frame.sandbox.add('allow-same-origin', 'allow-scripts', 'allow-popups', 'allow-popups-to-escape-sandbox');
    function onEmpty(event: MessageEvent): void {
      if (event.origin === bannerOrigin && event.source === frame.contentWindow && event.data === 'shop-ad-empty') {
        removeBanner?.();
      }
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      if (!open || token !== session() || !input.checked) { removeBanner?.(); return; }
      frame.src = bannerOrigin + '/shop';
    });
    frame.addEventListener('load', () => {
      if (open && token === session() && input.checked)
        frame.contentWindow?.postMessage('shop-ad-permit', bannerOrigin);
    });
    const verifyConsent = async (): Promise<void> => {
      if (!frame.isConnected || !frame.hasAttribute('src')) return;
      const observedGeneration = generation;
      const approved = token === session() ? await requestWebAdConsent(token) : false;
      if (!frame.isConnected || observedGeneration !== generation || approved === true) return;
      input.checked = false;
      removeBanner?.();
    };
    const lease = window.setInterval(() => detach('shop ad consent', verifyConsent()), 60_000);
    removeBanner = () => {
      window.clearInterval(lease);
      observer.disconnect();
      window.removeEventListener('message', onEmpty);
      frame.remove();
      removeBanner = undefined;
    };
    window.addEventListener('message', onEmpty);
    shop.append(frame);
    observer.observe(frame);
  }

  function apply(granted: boolean, token: string): void {
    input.checked = granted;
    if (granted) showBanner(token);
    else removeBanner?.();
  }

  async function refresh(granted?: boolean): Promise<void> {
    const current = ++generation;
    const token = open ? session() : null;
    status.textContent = '';
    if (!token) {
      controls.hidden = true;
      removeBanner?.();
      return;
    }
    input.disabled = true;
    if (granted === false) {
      pendingWithdrawal = token;
      removeBanner?.();
    }
    const change = granted ?? (pendingWithdrawal === token ? false : undefined);
    const result = await requestWebAdConsent(token, change);
    if (result !== null && change !== undefined && pendingWithdrawal === token) pendingWithdrawal = null;
    if (current !== generation || !open || token !== session()) return;
    controls.hidden = result === null && granted === undefined;
    input.disabled = false;
    if (result === null) {
      removeBanner?.();
      // On a failed withdrawal the checkbox stays checked so the same action can be retried.
      input.checked = change === false;
      status.textContent = t('shop.ads.unavailable');
      return;
    }
    apply(result, token);
    if (change !== undefined) channel?.postMessage('changed');
  }

  input.addEventListener('change', () => detach('shop ad consent', refresh(input.checked)));
  channel?.addEventListener('message', () => {
    if (!open) return;
    removeBanner?.();
    detach('shop ad consent', refresh());
  });
  return show => {
    if (open === show) return;
    open = show;
    detach('shop ad consent', refresh());
  };
}
