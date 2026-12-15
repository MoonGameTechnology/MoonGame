#!/usr/bin/env node
/* global window, document, localStorage */
/** Real mouse/touch/keyboard events on the shipped diplomacy controller and full game layout. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  enterSkirmish,
  instrumentedGame,
  launchBrowser,
  pressSpeed,
  serve,
  waitForApp,
  withDiagnostics,
} from './harnessKit.mjs';

const out = process.env.HARNESS_OUT ?? join(tmpdir(), 'void-harness', 'diplomacy');
mkdirSync(out, { recursive: true });
const site = await serve(
  await instrumentedGame(`
import { takeChat as receiveMessage } from './messageLog';
import { takeChatPage as deliverPage } from './diploWindow';
import { order as probeOrder } from './protoKernel';
import { act as probeAction } from '../../decisions/actions';
import { isForkSite as probeFork } from '../../packages/shared-core/src/index';
window.diploTest = {
  seed: () => {
    AI_PLAYERS.clear();
    if (s.approval) delete s.approval.p2;
    const base = s.players[ME];
    s.players = Object.fromEntries(['p1','p2','p3','p4'].map((id,i) => [id, {
      ...structuredClone(base), id, ai:i===3, name:['Alpha','Zulu','Beta','Crimson'][i]
    }]));
    for (const [id, p] of Object.entries(s.players)) NAME[id] = p.name;
    s.diplomacy = { 'p1|p2':'peace', 'p1|p3':'war', 'p1|p4':'alliance' };
    const owners = ['p1','p1',...Array(9).fill('p2'),...Array(3).fill('p3'),...Array(3).fill('p4')];
    Object.values(s.planets).filter(p=>!probeFork(p)).forEach((p,i)=>{p.owner=owners[i]??null;});
    refreshSeatNicks(location.origin,'probe','me',()=>renderDiplo(),true);
  },
  canGive: (ids) => ids.every(id => s.planets[id].owner === ME),
  incoming: () => receiveMessage({ id:'roster-dm', channel:'dm', from:'p3', to:ME, text:'Hello', at:s.time }),
  open: () => openDiplo('diplo'), refresh: () => renderDiplo(),
  offerPact: () => {
    const result = probeOrder(s,probeAction('p2','diplomacy.declare',{target:ME,stance:'pact'}),s.time);
    if (result.error) throw new Error(result.error);
    s = result.state;
    refreshThreadDiplo();
  },
  counter: () => {
    const planet = Object.values(s.planets).find(p=>p.owner==='p2' && !probeFork(p));
    const r = probeOrder(s,probeAction('p2','diplomacy.treaty',{op:'offer',target:ME,replaces:1,give:{passage:{provinces:[planet.id],landing:false}},request:{}}),s.time);
    if (r.error) throw new Error(r.error);
    s=r.state;
    refreshThreadDiplo();
  },
  fillMarket: () => {
    const list = probeOrder(s, probeAction(ME,'market.list',{side:'sell',resource:'food',amount:40,price:5}),s.time);
    if (list.error) throw new Error(list.error);
    const take = probeOrder(list.state,probeAction('p2','market.take',{id:list.state.market.at(-1).id,amount:15}),s.time);
    if(take.error) throw new Error(take.error);
    s = take.state;
    market.open();
  },
  history: () => initMessageLog({
    canMessageSeat,
    now: () => s.time, me: () => ME, changed: repaintFeeds, note, provinceName: placeName,
    chat: () => ({ chatHistory: true, sendChat() {}, requestChatHistory(query) {
      const rows = query.channel === 'dm' && query.to === 'p2'
        ? Array.from({ length: query.before ? 5 : 50 }, (_, i) => {
            const n = (query.before ? 0 : 5) + i;
            return { id:'history-' + n, channel:'dm', from:'p2', to:ME, text:'msg-' + n, at:n, sentAt:1000+n };
          }) : [];
      queueMicrotask(() => deliverPage(query, rows, rows.length === 50));
    } })
  }),
  dm: () => { pushMsg(ME, 'Ready?', false, 'p2'); openDiplo('msgs'); },
  sight: () => { s.players[ME].knownFactions = {p2:'crimson'}; refreshOpenPlayerCard(); },
  many: () => {
    for(let i=5;i<=50;i++) {const id='p'+i;s.players[id]={...s.players.p4,id};NAME[id]='House '+i;}
    renderDiplo();
  }
};
`),
);
const browser = await launchBrowser();
try {
  for (const [locale, width, height] of [
    ['ru', 1366, 900],
    ['ru', 390, 844],
    ['en', 390, 844],
    ['en', 740, 390],
  ]) {
    const phone = width < 500 || height < 520;
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: phone,
      hasTouch: phone,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.addInitScript((lang) => localStorage.setItem('vd.locale', lang), locale);
    await page.route('**/matches/probe/seats*', (route) =>
      route.fulfill({
        json: {
          seats: [
            { playerId: 'p1', nick: 'Zulu' },
            { playerId: 'p2', nick: 'Pilot 10' },
            { playerId: 'p3', nick: 'Pilot 2' },
          ],
        },
      }),
    );
    await withDiagnostics(page, `diplomacy-${locale}-${width}`, async () => {
      await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await waitForApp(page);
      await enterSkirmish(page, { tap: phone });
      await pressSpeed(page, '#spd-pause', { tap: phone });
      await page.evaluate(() => {
        window.diploTest.seed();
        window.diploTest.open();
      });
      await page.locator('.dp-prof[data-prof="p2"]').filter({ hasText: 'Pilot 10' }).waitFor();
      const press = (selector) =>
        phone ? page.locator(selector).tap() : page.locator(selector).click();
      const ids = () =>
        page
          .locator('#diplo .dp-row')
          .evaluateAll((rows) => rows.map((row) => row.dataset.rosterSeat));
      assert.equal(await page.locator('[data-msgseat="p4"]').count(), 0);
      assert.ok(await page.locator('[data-roster-seat="p4"] .dp-fav-track').isVisible());
      await press('[data-prof="p4"]');
      assert.equal(await page.locator('#playercard [data-msgseat]').count(), 0);
      await press('#playercard .pc-close');
      await page.evaluate(() => window.diploTest.incoming());
      const unread = page.locator('[data-msgseat="p3"] .dp-unread');
      assert.ok(await unread.isVisible());
      if (width === 390 && locale === 'ru') await page.locator('#diplo .dpbox').screenshot({path:join(out,'unread-roster.png')});
      await press('[data-msgseat="p3"]');
      await press('[data-tab="diplo"]');
      assert.equal(await unread.count(), 0);
      await page.evaluate(() => window.diploTest.dm());
      const dm = page.locator('[data-convo="p2"] .dp-cv-nm');
      assert.ok((await dm.innerText()).includes('Pilot 10'));
      if (width === 390 && locale === 'ru') await page.screenshot({path: join(out, 'session-nickname-ru.png')});
      await press('[data-convo="p2"]');
      assert.ok((await page.locator('.dp-thhead').innerText()).includes('Pilot 10'));
      const diplomacy = () => press('.dp-thhead [data-diplomacy="p2"]');
      const relation = () => page.locator('.dp-thhead .dp-relation').innerText();
      const peace = await relation();
      await page.locator('#dp-text').fill('draft');
      await diplomacy();
      assert.ok((await page.locator('.dp-menu h3').first().innerText()).includes('Pilot 10'));
      if (width === 390 && locale === 'ru') await page.screenshot({ path: join(out, 'chat-diplomacy-menu-ru.png') });
      await press('[data-choice="set-war"]');
      assert.equal(await relation(), peace);
      assert.ok((await page.locator('.dp-menu p').innerText()).includes('Pilot 10'));
      if (width === 390 && locale === 'ru') await page.screenshot({ path: join(out, 'chat-diplomacy-war-ru.png') });
      await press('.dp-menu [data-cancel]');
      await press('[data-choice="new"]');
      const side = page.locator('.tr-dialog fieldset').first();
      await press('[data-direction="give"]');
      await side.locator('[data-scope="selected"]').click();
      // Fog may remember our old home after a change of ownership.
      const offered = await side.locator('[name=province]').evaluateAll(nodes=>nodes.map(n=>n.value));
      assert.ok(offered.length && await page.evaluate(ids=>window.diploTest.canGive(ids),offered));
      await side.locator('[name=province]').first().check();
      await press('[data-treaty="preview"]');
      await press('[data-treaty="send"]');
      await page.locator('#dp-feed .tr-card [data-treaty="withdraw"]').waitFor();
      assert.equal(await page.locator('#dp-text').inputValue(), 'draft');
      assert.ok((await page.locator('#dp-feed .tr-card small').innerText()).includes('Pilot 10'));
      if (width === 390 && locale === 'ru') await page.screenshot({ path: join(out, 'chat-diplomacy-card-ru.png') });
      assert.equal(await page.locator('#dp-feed [data-treaty="map"]').count(), 0);
      assert.ok((await page.locator('.dp-thhead').innerText()).includes('Pilot 10'));
      await page.evaluate(() => window.diploTest.counter());
      const incoming = page.locator('#dp-feed .tr-card').filter({has:page.locator('[data-treaty="accept"]')});
      await incoming.scrollIntoViewIfNeeded();
      if (width === 390 && locale === 'ru') await page.screenshot({ path: join(out, 'treaty-thread-ru.png') });
      await press('#dp-feed [data-treaty="accept"]');
      await page.locator('#dp-feed [data-treaty="end"]').waitFor();
      await diplomacy();
      await page.locator('.dp-choice').filter({has:page.locator('[data-choice="trade"]')}).locator('summary').click();
      assert.ok(await page.locator('.dp-choice details[open] p').isVisible());
      await press('[data-choice="trade"]');
      const give = page.locator('.tr-dialog [data-leg="give"]');
      await give.locator('[data-share="metal"]').click();
      await give.locator('[data-percent="metal"]').fill('20');
      await page.locator('.tr-dialog [data-leg="request"] [data-share="energy"]').click();
      const bounds = await give.locator('.res-filters button').evaluateAll(nodes => nodes.map(n => {
        const r = n.getBoundingClientRect();return [r.x,r.width];
      }));
      assert.ok(Math.max(...bounds.map(r=>r[1]))-Math.min(...bounds.map(r=>r[1]))<1);
      assert.ok(bounds.every((item,i)=>i===0||item[0]>=bounds[i-1][0]+bounds[i-1][1]));
      if (width === 390 && locale === 'ru') await page.screenshot({path:join(out,'trade-agreement-ru.png')});
      await press('[data-treaty="preview"]');
      await press('[data-treaty="send"]');
      await page.locator('#dp-feed [data-treaty="withdraw"][data-id="3"]').waitFor();
      await diplomacy();
      await press('[data-choice="embargo"]');
      await page.locator('.tr-dialog [data-good="metal"]').selectOption('sell');
      await press('.tr-dialog [data-treaty="save"]');
      await diplomacy();
      await press('[data-choice="embargo"]');
      assert.equal(await page.locator('.tr-dialog [data-good="metal"]').inputValue(),'sell');
      await press('.tr-dialog [data-treaty="close"]');
      assert.equal(await relation(), peace);
      await diplomacy();
      await press('[data-choice="history"]');
      await page.locator('.tr-dialog [data-treaty="end"]').waitFor();
      await press('.tr-dialog [data-treaty="close"]');
      await diplomacy();
      await press('[data-choice="offer-pact"]');
      // An incoming proposal while Send is open must not turn that tap into acceptance.
      await page.evaluate(() => window.diploTest.offerPact());
      assert.equal(await page.locator('[data-confirm="offer-pact"]').count(), 0);
      assert.ok(await page.locator('[data-choice="accept-pact"]').isVisible());
      await press('.dp-menu [data-dismiss]');
      await press('#dp-feed [data-decline="stance"]');
      assert.equal(await relation(), peace);
      await diplomacy();
      await press('[data-choice="offer-pact"]');
      await press('[data-confirm="offer-pact"]');
      assert.equal(await relation(), peace);
      await diplomacy();
      assert.ok(await page.locator('[data-choice="offer-pact"]').isDisabled());
      await press('[data-choice="withdraw-pact"]');
      await page.locator('#dp-feed [data-withdraw="pact"]').waitFor({ state: 'detached' });
      assert.equal(await relation(), peace);
      await diplomacy();
      await press('[data-choice="offer-pact"]');
      await press('[data-confirm="offer-pact"]');
      await press('#dp-feed [data-withdraw="pact"]');
      await page.locator('#dp-feed [data-withdraw="pact"]').waitFor({ state: 'detached' });
      // Either surface can retract the sender's pending intel proposal.
      for (const inMenu of [true, false]) {
        await diplomacy();
        await press('[data-choice="offer-maps"]');
        await press('[data-confirm="offer-maps"]');
        const withdraw = '#dp-feed [data-decline="withdraw-map"]';
        await page.locator(withdraw).waitFor();
        if (inMenu) {
          await diplomacy();
          await press('[data-choice="withdraw-maps"]');
        } else await press(withdraw);
        await page.locator(withdraw).waitFor({ state: 'detached' });
        assert.equal(await page.locator('#dp-text').inputValue(), 'draft');
      }
      assert.equal(await relation(), peace);
      await diplomacy();
      await press('[data-choice="set-war"]');
      await press('[data-confirm="set-war"]');
      assert.notEqual(await relation(), peace);
      await diplomacy();
      assert.equal(await page.locator('[data-choice="set-war"], [data-choice="new"]').count(), 0);
      assert.ok(await page.locator('[data-choice="offer-peace"]').isVisible());
      await press('.dp-menu [data-dismiss]');
      // Restore the roster fixture before its independent ordering assertions.
      await page.evaluate(() => { window.diploTest.seed(); window.diploTest.history(); window.diploTest.refresh(); });
      await page.locator('#dp-feed .dp-line').filter({ hasText: 'msg-54' }).waitFor();
      await page.locator('#dp-text').fill('draft');
      await press('.dp-older');
      await page.locator('#dp-feed .dp-line').filter({ hasText: 'msg-0' }).waitFor();
      assert.equal(await page.locator('#dp-feed .dp-line').filter({ hasText: 'msg-54' }).count(), 1);
      assert.equal(await page.locator('#dp-text').inputValue(), 'draft');
      assert.equal(await page.locator('.dp-older').count(), 0);
      await press('.dp-thhead [data-nickseat="p2"]');
      assert.equal(await page.locator('#playercard .pc-head b').innerText(), 'Pilot 10');
      assert.equal(await page.locator('#playercard .pc-k').filter({hasText: /Фракция|Faction/}).count(), 0);
      await page.evaluate(() => window.diploTest.sight());
      assert.ok(await page.locator('#playercard .pc-v').filter({hasText: /Багровая гегемония|Crimson Hegemony/i}).isVisible());
      if (width === 390 && locale === 'ru') await page.screenshot({path: join(out, 'session-player-contact-ru.png')});
      await press('.pc-close');
      await press('[data-tab="diplo"]');
      assert.deepEqual(await ids(), ['p1', 'p3', 'p2', 'p4']);
      await press('[data-sort-worlds="p1"]');
      assert.deepEqual(await ids(), ['p2', 'p4', 'p3', 'p1']);
      await press('[data-sort-worlds="p2"]');
      assert.deepEqual(await ids(), ['p1', 'p4', 'p3', 'p2']);
      if (phone) {
        // Phone: sorting and filters sit behind one button, closed until asked for.
        assert.equal(await page.locator('[data-sort="name"]').isVisible(), false);
        await press('.dp-ftoggle');
        assert.equal(await page.locator('.dp-ftoggle').getAttribute('aria-expanded'), 'true');
      } else {
        assert.equal(await page.locator('.dp-ftoggle').isVisible(), false);
      }
      for (const [key, expected] of [
        ['name', ['p4', 'p3', 'p2', 'p1']],
        ['name', ['p1', 'p2', 'p3', 'p4']],
        ['worlds', ['p2', 'p4', 'p3', 'p1']],
        ['worlds', ['p1', 'p4', 'p3', 'p2']],
        ['stance', ['p1', 'p3', 'p2', 'p4']],
        ['stance', ['p4', 'p2', 'p3', 'p1']],
      ]) {
        await press(`[data-sort="${key}"]`);
        assert.deepEqual(await ids(), expected);
        assert.equal(
          await page.locator(`[data-sort="${key}"]`).getAttribute('aria-pressed'),
          'true',
        );
      }
      // Type through real input events: replacing the window must preserve focus and caret.
      await press('#dp-search');
      await page.locator('#dp-search').pressSequentially('pILoT');
      assert.equal(await page.locator('#dp-search').inputValue(), 'pILoT');
      assert.deepEqual(await ids(), ['p2', 'p3']);
      await page.evaluate(() => window.diploTest.refresh());
      assert.equal(await page.evaluate(() => document.activeElement.id), 'dp-search');
      await page.locator('#dp-search').pressSequentially(' 2');
      assert.deepEqual(await ids(), ['p3']);
      await press('[data-ftype="ai"]');
      assert.deepEqual(await ids(), []);
      await press('.dp-fclear');
      assert.equal((await ids()).length, 4);
      assert.equal(await page.locator('#dp-search').inputValue(), '');
      await press('[data-fstance="peace"]');
      assert.deepEqual(await ids(), ['p2']);
      await press('.dp-fclear');
      const edges = await page.locator('.dp-w').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().right));
      assert.ok(Math.max(...edges) - Math.min(...edges) < 1);
      await page.locator('[data-msgseat="p3"]').focus();
      await page.keyboard.press('Enter');
      assert.ok(await page.locator('#dp-text').isVisible());
      await press('[data-tab="diplo"]');
      await press('[data-sort="name"]');
      await page.screenshot({ path: join(out, `diplomacy-${locale}-${width}.png`) });
      await page.evaluate(() => window.diploTest.many());
      const list = page.locator('#diplo .dp-list');
      await list.evaluate((el) => {
        el.scrollTop = 150;
      });
      const before = await list.evaluate((el) => el.scrollTop);
      assert.ok(before > 0);
      await page.evaluate(() => window.diploTest.refresh());
      assert.equal(await list.evaluate((el) => el.scrollTop), before);
      await press('[data-sort="worlds"]');
      assert.equal(await list.evaluate((el) => el.scrollTop), 0);
      await press('.dp-close');
      await page.evaluate(() => window.diploTest.open());
      assert.equal(await page.locator('[data-sort="worlds"]').getAttribute('aria-pressed'), 'true');
      const overflow = await page
        .locator('#diplo .dpbox')
        .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      assert.equal(overflow, false);
      if (phone) {
        const small = await page
          .locator('.dp-tools button, .dp-tools input, .roster-mail')
          .evaluateAll((els) =>
            els
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return r.height < 44 || r.width < 44;
              })
              .map((el) => el.className),
          );
        assert.deepEqual(small, []);
      }
      await press('.dp-close');
      await page.evaluate(() => window.diploTest.fillMarket());
      await press('[data-market-view="history"]');
      const receipt = page.locator('#market .mk-fill').first();
      await receipt.locator('summary').click();
      assert.ok((await receipt.locator('dl').innerText()).includes('11.25'));
      await press('[data-mhistorygood="energy"]');
      assert.equal(await page.locator('#market .mk-fill').count(),0);
      await press('[data-mhistorygood="food"]');
      await receipt.locator('summary').click();
      if(width===390 && locale==='ru') await page.screenshot({path:join(out,'market-history-ru.png')});
      const filters = await page.locator('#market .res-filters').evaluate(el => {
        const buttons = Array.from(el.querySelectorAll('button'),b=>b.getBoundingClientRect());
        const style = window.getComputedStyle(el);
        return [Math.max(...buttons.map(b=>b.y))-Math.min(...buttons.map(b=>b.y)),
          Math.max(...buttons.map(b=>b.width))-Math.min(...buttons.map(b=>b.width)),
          el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-(buttons.at(-1).right-buttons[0].left)];
      });
      assert.ok(filters.every(n=>Math.abs(n)<2),JSON.stringify(filters));
      assert.deepEqual(errors, []);
    });
    console.log(
      `PASS diplomacy ${locale} ${width}×${height}: sorting, search, filters, keyboard, refresh, scroll and reopen`,
    );
    await context.close();
  }
} finally {
  await browser.close();
  await site.close();
}
