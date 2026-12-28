#!/usr/bin/env node
/* global window, document, CustomEvent, localStorage */
// Both distribution paths against the real built UI; network/install bridge is
// substituted, never a silent Android install or a contact to public GitHub.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import jsQR from 'jsqr';
import { launchBrowser, serve, builtPage, waitForApp, enterHubByCallsign as enterHub } from './harnessKit.mjs';
const require=createRequire(import.meta.url);
const {PNG}=createRequire(require.resolve('qrcode/package.json'))('pngjs');
const config=JSON.parse(readFileSync('mobile/distribution.json','utf8'));
const root=config.origin+config.basePath;
const selectLanguage = (page, locale) => page.addInitScript(lang => localStorage.setItem('vd.locale', lang), locale);
const link=root+'/player/latest.apk';
const ANDROID_UA='Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36';
const IPHONE_UA='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const fulfilApk=async(page)=>{let requested='';await page.route(link,async route=>{requested=route.request().url();await route.fulfill({contentType:'application/vnd.android.package-archive',headers:{'Content-Disposition':'attachment; filename=probe.apk'},body:'APK download fixture'});});return ()=>requested;};
// Even signed legacy manifests can carry internal commit/repository metadata.
// None of it belongs in the update prompt, whether plain text or markup.
const hostileNotes='Merge pull request #1864 from MoonGameTechnology/MoonGame/feat/player-card-stats\nhttps://github.com/MoonGameTechnology/MoonGame <img src=x onerror="window.__xss=1">';
// The real key signs in CI only. The harness bakes its own public key into the served
// build so the actual WebCrypto check runs; a file signed by any other key must fail.
const testKey=generateKeyPairSync('ed25519'),strangerKey=generateKeyPairSync('ed25519');
const testPublic=Buffer.from(testKey.publicKey.export({format:'jwk'}).x,'base64url').toString('base64');
const withTestKey=html=>{const out=html.toString().replace(/manifestPublicKey:"[^"]*"/,`manifestPublicKey:"${testPublic}"`);assert.notEqual(out,html.toString(),'built page must carry the baked manifest key');return out;};
const signed=(m,key=testKey.privateKey)=>{const payload=Buffer.from(JSON.stringify(m));return {payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')};};
const fixtures={'/':withTestKey(builtPage()),'/player':withTestKey(builtPage('void-dominion-player.html'))};
const pages=await serve(fixtures);
// Serve the production origin entirely in memory. All other requests stay blocked.
async function openSite(page, profile) {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== config.origin) return route.abort();
    if (url.pathname === profile) return route.fulfill({ contentType: 'text/html', body: fixtures[profile] });
    if (url.pathname === '/auth/status') return route.fulfill({ contentType: 'application/json', body: '{"enabled":false}' });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(config.origin + profile);
  await waitForApp(page);
}
const browser=await launchBrowser();
const errors=[];mkdirSync('.playwright-mcp',{recursive:true});
try {
  for(const [profile,locale] of [['/','ru'],['/player','en']]) {
    const page=await browser.newPage({viewport:{width:1366,height:1000},locale});page.on('pageerror',e=>errors.push(e.message));
    await selectLanguage(page, locale);
    await page.goto(pages.url+profile);await waitForApp(page);
    assert.equal(await page.locator('#capk,#hub-android').count(),0,'another site cannot offer the main APK');
    await openSite(page,profile);
    assert.equal(await page.locator('#capk').getAttribute('href'),link);
    await enterHub(page,'APK download probe');
    // The button sits beside the callsign; hovering it on a mouse PC opens the QR.
    await page.locator('.hub-id #hub-android-download').waitFor({state:'visible'});
    assert.equal(await page.locator('#hub .hub-banner').count(),0,'the brand row must not return');
    assert.equal(await page.locator('#hub-android-download').getAttribute('href'),link);
    assert.equal((await page.locator('#hub-android-download').textContent()).trim(),locale==='ru'?'Скачать APK':'Download APK');
    assert.equal(await page.locator('#hub-android-qr').isVisible(),false,'QR opens on hover, not over the hub');
    await page.locator('#hub-android-download').hover();await page.locator('#hub-android-qr').waitFor({state:'visible'});
    assert.equal(await page.locator('#hub-android-qr').getAttribute('href'),link);
    const png=PNG.sync.read(await page.locator('#hub-android-qr svg').screenshot());
    assert.equal(jsQR(new Uint8ClampedArray(png.data),png.width,png.height)?.data,link,'QR must decode to the download URL');
    await page.screenshot({path:`.playwright-mcp/android-hub-${profile==='/'?'dev':'player'}.png`});
    const requested=await fulfilApk(page);
    const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#hub-android-download').click()]);
    assert.equal(requested(),link);assert.equal(download.suggestedFilename(),'probe.apk');
    await page.close();
    // Android phone browser: compact button beside the callsign, fully on screen.
    for(const width of [390,360,320]) {
      const phone=await browser.newPage({viewport:{width,height:844},hasTouch:true,isMobile:true,userAgent:ANDROID_UA,locale});phone.on('pageerror',e=>errors.push(e.message));
      await selectLanguage(phone, locale);
      await openSite(phone,profile);
      await enterHub(phone,'APK phone probe',true);
      const btn=await phone.locator('.hub-id #hub-android-download').boundingBox(),nick=await phone.locator('#hub-name').boundingBox();
      assert.ok(btn&&nick,'phone profile shows the APK button');
      assert.ok(btn.x>=0&&btn.x+btn.width<=width,`APK button stays on screen at ${width}px`);
      assert.ok(nick.x+nick.width<=btn.x,`APK button sits beside the callsign, not over it, at ${width}px`);
      assert.ok(btn.width>=44&&btn.height>=44,'phone download remains a finger-sized target');
      assert.equal(await phone.locator('#hub-android-qr').isVisible(),false,'a phone gets the file, not a QR');
      if(width===390){const asked=await fulfilApk(phone);const [file]=await Promise.all([phone.waitForEvent('download'),phone.locator('#hub-android-download').tap()]);assert.equal(asked(),link);assert.equal(file.suggestedFilename(),'probe.apk');await phone.screenshot({path:`.playwright-mcp/android-hub-phone-${profile==='/'?'dev':'player'}.png`});}
      await phone.close();
    }
    // iOS cannot install an APK: no button that leads to a file nothing can open.
    const iphone=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,userAgent:IPHONE_UA,locale});
    await selectLanguage(iphone, locale);
    await openSite(iphone,profile);await enterHub(iphone,'APK iPhone probe',true);
    assert.equal(await iphone.locator('#capk,#hub-android').count(),0,'iPhone must not be offered an APK');
    await iphone.close();
  }
  for(const lane of ['alpha','player']) {
    for(const scenario of ['newer','stale','forged','equal','older','offline']) {
      const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,locale:lane==='alpha'?'ru':'en'});page.on('pageerror',e=>errors.push(e.message));
      await selectLanguage(page, lane === 'alpha' ? 'ru' : 'en');
      const vc=scenario==='newer'||scenario==='stale'||scenario==='forged'?43:scenario==='equal'?42:41;
      const apkSha256='c'.repeat(64);
      const apkUrl=`${root}/${lane}/${vc}-deadbee/void-dominion-${lane}.apk`;
      let requests=0;
      await page.addInitScript(()=>{window.__BUILD__={versionCode:42,sha:'abc1234',versionName:'installed-42'};window.__installs=[];window.VoidNative={installVerified:(url,sha)=>{window.__installs.push([url,sha]);window.dispatchEvent(new CustomEvent('void-apk-update',{detail:'E_UPDATE_DIGEST'}));}};});
      await page.route(root+`/${lane}/latest.json`,async route=>{requests++;if(scenario==='offline')return route.abort('failed');const changed=scenario==='stale'&&requests>1;const versionCode=changed?44:vc;const currentUrl=changed?`${root}/${lane}/44-deadbee/void-dominion-${lane}.apk`:apkUrl;return route.fulfill({contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(signed({versionCode,versionName:`${lane}-deadbee`,sha:'deadbee',apkUrl:currentUrl,notes:hostileNotes,apkSha256:changed?'d'.repeat(64):apkSha256,appId:lane==='alpha'?'com.voiddominion.prototype':'com.voiddominion.player',signerSha256:config.signerSha256},scenario==='forged'?strangerKey.privateKey:undefined))});});
      await page.goto(pages.url+(lane==='player'?'/player':'/'));
      const blocked=scenario==='newer'||scenario==='stale';
      if(!blocked)await waitForApp(page);
      await page.waitForFunction(()=>document.getElementById('cver')?.textContent?.includes('installed-42'));
      if(!blocked)assert.equal(await page.locator('#capk,#hub-android').count(),0,'APK must not advertise another installation');
      if(scenario==='newer'||scenario==='stale') {
        await page.locator('#updbar').waitFor({state:'visible'});assert.notEqual(await page.locator('#ub-go').getAttribute('href'),apkUrl,'no unverified plain-link download');
        const copy=(await page.locator('#updbar').innerText()).replace(/\s+/g,' ').trim();
        assert.equal(copy,lane==='alpha'?'Чтобы продолжить игру, установи обновление Скачать обновление':'Install the update to continue playing Download update');
        assert.equal(await page.locator('#updbar img').count(),0);assert.equal(await page.evaluate(()=>window.__xss),undefined);
        await page.screenshot({path:`.playwright-mcp/android-update-prompt-${lane}.png`});
        await page.locator('#ub-go').click();await page.waitForFunction(()=>window.__installs.length===1);const expectedUrl=scenario==='stale'?`${root}/${lane}/44-deadbee/void-dominion-${lane}.apk`:apkUrl;assert.deepEqual(await page.evaluate(()=>window.__installs),[[expectedUrl,scenario==='stale'?'d'.repeat(64):apkSha256]]);
        assert.equal(await page.locator('#ub-status').textContent(),lane==='alpha'?'✗ файл не совпал с подписанной версией, установка отменена':"✗ the file doesn't match the signed version, install cancelled");
        await page.screenshot({path:`.playwright-mcp/android-update-${lane}.png`});
        await page.keyboard.press('Escape');assert.equal(await page.locator('#updbar:modal').isVisible(),true);
        assert.equal(await page.locator('#ub-later').count(),0);
      } else { await page.waitForTimeout(250);assert.equal(await page.locator('#updbar').isVisible(),false); }
      assert.equal(requests,scenario==='newer'||scenario==='stale'?2:1);await page.close();
    }
  }
  assert.deepEqual(errors,[]);console.log('APK site: header download on desktop (hover QR decoded) and Android phones 390/360/320, none on iPhone (dev/player), APK newer/forged/equal/older/offline, signed manifest, verified native install handoff, no release notes or build identity in prompt: passed');
} finally {await browser.close();await pages.close();}
