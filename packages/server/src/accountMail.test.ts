import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { MemoryArsenalStore, MemoryDropStore } from './store';
import { MemoryMetaMarket } from './metaMarket';
import { MemoryMetaEconomyStore } from './metaEconomyStore';
import { registerMailbox, sendCompensation } from './accountMail';
import { privateMatches } from './privateMatches';
import { registerMatchApi } from './matchApi';
import type { FastifyRequest } from 'fastify';

const identify = async (req: FastifyRequest) => {
  const login = req.headers['x-test-user'];
  return typeof login === 'string' ? { accountId: login, login } : null;
};
function economy() {
  const arsenal = new MemoryArsenalStore();
  const wallet = new MemoryMetaMarket(arsenal);
  return { wallet, store: new MemoryMetaEconomyStore(arsenal, new MemoryDropStore(), wallet) };
}
it('delivers once and credits both wallets once even with two simultaneous claims', async () => {
  const { store, wallet } = economy();
  const app = Fastify();
  registerMailbox(app, store, identify);
  const draft = {
    requestId: 'incident-1',
    login: 'alice',
    subject: 'Restored match',
    sovereigns: 500,
    warrants: 90,
  };
  expect(await sendCompensation(store, 'alice', 'admin', draft, 123)).toBe(true);
  expect(await sendCompensation(store, 'alice', 'admin', draft, 124)).toBe(true);
  expect(await sendCompensation(store, 'alice', 'admin', { ...draft, sovereigns: 250 }, 125)).toBe(
    false,
  );
  const letters = (
    await app.inject({ url: '/mailbox', headers: { 'x-test-user': 'alice' } })
  ).json().letters;
  expect(letters).toHaveLength(1);
  const url = '/mailbox/' + letters[0].id + '/claim';
  const claim = (user: string) =>
    app.inject({ method: 'POST', url, headers: { 'x-test-user': user } });
  expect((await app.inject({ url: '/mailbox' })).statusCode).toBe(401);
  expect((await claim('bob')).statusCode).toBe(404);
  const [a, b] = await Promise.all([claim('alice'), claim('alice')]);
  expect(a.statusCode).toBe(200);
  expect(a.json()).toEqual(b.json());
  expect((await store.read('alice')).sovereigns).toBe(500);
  expect(await wallet.balance('alice')).toBe(90);
  await app.close();
});

it('requires host access for private creation and admits free guests only with the room password', async () => {
  const { store } = economy();
  const app = Fastify();
  registerMatchApi(app, {
    identify,
    canCreate: () => false,
    privateRooms: privateMatches(
      store,
      async (id) => id === 'host',
      async () => null,
    ),
    createMatch: async (choice) => ({
      matchId: choice?.reservedId ?? 'public',
      seats: ['blue', 'green'],
    }),
    join: async () => ({ playerId: 'green', token: 'test-join' }),
  });
  const create = (user: string, payload: object) =>
    app.inject({ method: 'POST', url: '/matches', headers: { 'x-test-user': user }, payload });
  expect((await create('host', {})).statusCode).toBe(403);
  expect((await create('guest', { roomPassword: 'party' })).statusCode).toBe(403);
  const id = (await create('host', { roomPassword: 'party' })).json().matchId;
  expect(id).toMatch(/^private-/);
  const url = '/matches/' + id + '/join';
  expect((await app.inject({ url, headers: { 'x-test-user': 'guest' } })).statusCode).toBe(403);
  expect((await app.inject({ url, headers: { 'x-test-user': 'host' } })).statusCode).toBe(200);
  expect(
    (
      await app.inject({
        method: 'POST',
        url,
        headers: { 'x-test-user': 'guest' },
        payload: { password: 'party' },
      })
    ).statusCode,
  ).toBe(200);
  await app.close();
});
