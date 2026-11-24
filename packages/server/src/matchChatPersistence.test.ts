import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Pool } from 'pg';
import { WebSocket } from 'ws';
import { describe, expect, it } from 'vitest';
import type { ServerMessage } from '@void/protocol';
import {
  CHAT_PAGE_SIZE,
  coalitionSeatKey,
  MemoryMatchChat,
  PostgresMatchChat,
  type ChatEntry,
  type ChatReader,
  type MatchChatStore,
} from './matchChatStore';
import { createDevMatch, loadShippedData } from './scenario';
import { snapshotOf } from './persistence';
import { eraseAccountDatabase } from './accountErasure';
import { migrate, PostgresMatchStore, PostgresAccountStore } from './store';
import { createMultiplayerServer } from './wsServer';

const data = loadShippedData();
const reader: ChatReader = {
  seat: 'green',
  key: 'g',
  current: ['g', 'b', 'r'],
  allies: ['g', 'b'],
};
const db = process.env.DATABASE_URL;

async function checkPages(store: MatchChatStore, match: string) {
  const make = (n: number, dm: boolean): ChatEntry => ({
    message: {
      id: match + n,
      text: 'line ' + n,
      from: 'blue',
      at: 15,
      sentAt: 20,
      channel: dm ? 'dm' : 'session',
      ...(dm ? { to: 'green' } : {}),
    },
    sender: 'b',
    target: dm ? 'g' : null,
    audience: dm ? ['b', 'g'] : [],
  });
  await store.append(match, make(-1, true));
  for (let i = 0; i < 107; i++) await store.append(match, make(i, false));
  const recent = await store.read(match, reader);
  expect(recent).toHaveLength(101);
  expect(recent[0]!.message.text).toBe('line -1');
  const page = await store.read(match, reader, { channel: 'session' });
  expect(page).toHaveLength(CHAT_PAGE_SIZE + 1);
  const previous = await store.read(match, reader, {
    channel: 'session',
    before: page[1]!.message.id,
  });
  expect(previous.at(-1)!.message.text).toBe(page[0]!.message.text);
  expect(await store.read(match, reader, { channel: 'session', before: match + '-1' })).toEqual([]);
  expect(
    await store.read(match, { ...reader, key: 'replacement' }, { channel: 'dm', to: 'blue' }),
  ).toEqual([]);
}
async function checkCoalition(store: MatchChatStore, match: string) {
  const entry: ChatEntry = {
    sender: 'b',
    target: null,
    audience: ['b', 'g'],
    message: { id: match + '-coal', from: 'blue', channel: 'coalition', at: 20, text: 'allies' },
  };
  await store.append(match, entry);
  const visible = (r: ChatReader) => store.read(match, r, { channel: 'coalition' });
  expect(await visible(reader)).toHaveLength(1);
  expect(await visible({ ...reader, allies: ['g'] })).toEqual([]);
  expect(
    await visible({ seat: 'red', key: 'r', current: reader.current, allies: ['b', 'r'] }),
  ).toEqual([]);
  const named = { ...entry, audience: ['b', coalitionSeatKey(match, 'g', 'original')], message: { ...entry.message, id: match + '-named', coalitionId: 'c1' } };
  await store.append(match, named);
  // The author left, the original recipient stayed, and a third player joined later.
  const stayed = { ...reader, account: 'original', coalitionId: 'c1', allies: ['g', 'r'], current: ['g', 'r'] };
  expect((await visible(stayed)).map(e => e.message.id)).toEqual([named.message.id]);
  expect((await store.read(match, stayed)).filter(e => e.message.channel === 'coalition')).toHaveLength(1);
  expect(await visible({ ...stayed, account: 'new-occupant' })).toEqual([]);
  expect(await visible({ ...stayed, seat: 'red', key: 'r' })).toEqual([]);
  expect(await visible({ ...reader, coalitionId: 'c2' })).toEqual([]);
}
it('keeps an old DM preview and pages through the chosen conversation on a frozen match clock', async () => {
  const store = new MemoryMatchChat();
  await checkPages(store, 'm');
  await checkCoalition(store, 'm');
});

describe.skipIf(!db)('durable match chat', () => {
  it('orders pages and removes private talk when its seat is released; removes expired chat without deleting the result', async () => {
    const pool = new Pool({ connectionString: db });
    const id = randomUUID();
    try {
      await migrate(pool);
      const matches = new PostgresMatchStore(pool),
        chat = new PostgresMatchChat(pool),
        seats = new PostgresAccountStore(pool);
      const snapshot = snapshotOf(createDevMatch(data, { id }));
      await matches.save(snapshot);
      await checkPages(chat, id);
      await checkCoalition(chat, id);
      await seats.resolveSeat(id, 'tester', ['blue']);
      await seats.releaseSeat(id, 'tester');
      expect(await chat.read(id, reader, { channel: 'dm', to: 'blue' })).toEqual([]);
      await matches.save({ ...snapshot, status: 'ended', endedAt: 1 });
      await chat.pruneEnded(2);
      expect(await chat.read(id, reader)).toEqual([]);
      expect(await matches.load(id)).not.toBeNull();
    } finally {
      await pool.end();
    }
  });

  it('erases the account’s public and private messages while preserving unrelated talk', async () => {
    const pool = new Pool({ connectionString: db, max: 1 });
    const match = randomUUID(),
      account = randomUUID(),
      login = 'qa-' + randomUUID();
    try {
      await migrate(pool);
      await new PostgresMatchStore(pool).save(snapshotOf(createDevMatch(data, { id: match })));
      await pool.query('INSERT INTO users(id,login,pass_hash) VALUES($1,$2,$3)', [
        account,
        login,
        'test',
      ]);
      await new PostgresAccountStore(pool).resolveSeat(match, login, ['green']);
      const chat = new PostgresMatchChat(pool);
      const message = {
        id: '',
        from: 'blue',
        at: 0,
        text: 'private',
        channel: 'dm' as const,
        to: 'green',
      };
      await chat.append(match, {
        message: { ...message, id: randomUUID() },
        sender: 'b',
        target: 'g',
        audience: ['b', 'g'],
      });
      const priv = { channel: 'dm' as const, to: 'blue' };
      expect(await chat.read(match, { ...reader, account }, priv)).toHaveLength(1);
      expect(await chat.read(match, { ...reader, account: randomUUID() }, priv)).toEqual([]);
      for (const from of ['blue', 'green'])
        await chat.append(match, {
          sender: from,
          target: null,
          audience: [],
          message: { id: randomUUID(), from, channel: 'session', at: 0, text: from },
        });
      await eraseAccountDatabase(pool, {
        accountId: account,
        login,
        replacement: 'deleted:' + randomUUID(),
      });
      expect((await chat.read(match, reader)).map((e) => e.message.text)).toEqual(['blue']);
    } finally {
      await pool.end();
    }
  });
  it('reconnects and restarts the WebSocket server and database pool, retaining the same private message once', async () => {
    const id = randomUUID();
    const start = async () => {
      const pool = new Pool({ connectionString: db });
      await migrate(pool);
      const matches = new PostgresMatchStore(pool);
      const saved = await matches.load(id);
      const room = createDevMatch(data, {
        id,
        players: ['green', 'red', 'blue'],
        initialState: saved?.state,
        chatStore: new PostgresMatchChat(pool),
      });
      if (!saved) await matches.save(snapshotOf(room));
      const server = createMultiplayerServer({ room });
      const url = await server.listen();
      return {
        url,
        close: async () => {
          await server.close();
          await room.drain();
          await pool.end();
        },
      };
    };
    let host = await start();
    const open = async (seat: string) => {
      const ws = new WebSocket(host.url + '?player=' + seat);
      const frames: ServerMessage[] = [];
      ws.on('message', (b) => frames.push(JSON.parse(b.toString()) as ServerMessage));
      await once(ws, 'open');
      await expect.poll(() => frames.some((f) => f.type === 'welcome')).toBe(true);
      return { ws, frames };
    };
    const text = (frames: ServerMessage[]) =>
      frames.flatMap((f) => (f.type === 'chat.msg' ? [f.message.text] : []));
    try {
      const a = await open('green');
      a.ws.send(
        JSON.stringify({ type: 'chat.send', channel: 'dm', to: 'red', text: 'meet at the gate' }),
      );
      a.ws.send(JSON.stringify({ type: 'chat.send', channel: 'session', text: 'hello session' }));
      await expect.poll(() => text(a.frames)).toEqual(['meet at the gate', 'hello session']);
      const original = a.frames.find((f) => f.type === 'chat.msg');
      a.ws.close();
      await once(a.ws, 'close');
      const rejoined = await open('green');
      await expect.poll(() => text(rejoined.frames)).toEqual(['meet at the gate', 'hello session']);
      rejoined.ws.close();
      await once(rejoined.ws, 'close');
      await host.close();
      host = await start();
      const b = await open('red');
      await expect.poll(() => text(b.frames)).toEqual(['meet at the gate', 'hello session']);
      expect(b.frames.find((f) => f.type === 'chat.msg')).toMatchObject({
        ...original,
        history: true,
      });
      b.ws.send(JSON.stringify({ type: 'chat.history', channel: 'dm', to: 'green' }));
      await expect
        .poll(() => b.frames.find((f) => f.type === 'chat.page'))
        .toMatchObject({
          messages: [{ text: 'meet at the gate' }],
          more: false,
        });
      // Third participant only receives the public replay.
      const third = await open('blue');
      third.ws.send(JSON.stringify({ type: 'chat.history', channel: 'dm', to: 'green' }));
      await expect
        .poll(() => third.frames.find((f) => f.type === 'chat.page'))
        .toMatchObject({ messages: [] });
      expect(text(third.frames)).toEqual(['hello session']);
      b.ws.close();
      third.ws.close();
    } finally {
      await host.close();
    }
  }, 20_000);
});
