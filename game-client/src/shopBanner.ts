const bannerOrigin = 'https://ads.playaverion.com';

// Separate origin gives VK working browser storage without access to the game session.
export function mountShopBanner(shop: HTMLElement): void {
  const frame = document.createElement('iframe');
  frame.title = 'VK';
  frame.className = 'shop-inpage';
  frame.sandbox.add('allow-same-origin', 'allow-scripts', 'allow-popups', 'allow-popups-to-escape-sandbox');
  shop.append(frame);
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    function onEmpty(event: MessageEvent): void {
      if (event.origin === bannerOrigin && event.source === frame.contentWindow && event.data === 'shop-ad-empty') {
        window.removeEventListener('message', onEmpty);
        frame.remove();
      }
    }
    window.addEventListener('message', onEmpty);
    frame.src = bannerOrigin + '/shop';
  });
  observer.observe(frame);
}
