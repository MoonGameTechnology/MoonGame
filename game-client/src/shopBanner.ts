// The ad gets an opaque origin so its script cannot access the game's session.
export function mountShopBanner(shop: HTMLElement): void {
  const frame = document.createElement('iframe');
  frame.title = 'VK';
  frame.className = 'shop-inpage';
  frame.sandbox.add('allow-scripts', 'allow-popups', 'allow-popups-to-escape-sandbox');
  shop.append(frame);
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    function onEmpty(event: MessageEvent): void {
      if (event.source === frame.contentWindow && event.data === 'shop-ad-empty') {
        window.removeEventListener('message', onEmpty);
        frame.remove();
      }
    }
    window.addEventListener('message', onEmpty);
    frame.srcdoc = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box}html,body,#adman-ads{margin:0;width:100%;height:100%;overflow:hidden}</style>
<div id="adman-ads"></div>
<script>function empty(){parent.postMessage('shop-ad-empty','https://playaverion.com')}</script>
<script async src="https://ad.mail.ru/static/vk-adman.js?slot=2132473" onerror="empty()"></script>
<script>setTimeout(()=>{if(!document.querySelector('#adman-ads iframe,#adman-ads video,#adman-ads img'))empty()},20000)</script>`;
  });
  observer.observe(frame);
}
