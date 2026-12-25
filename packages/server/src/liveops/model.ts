import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { Simulation } from './monetization';
import { commerceOffers } from '../commerceCatalog';
import { z } from 'zod';
import type { AccountMail } from '@void/protocol';

export const personnel = [
  'editor',
  'publisher',
  'responder',
  'security_owner',
  'auditor',
  'reader',
] as const;
export type Role = (typeof personnel)[number];
export const caseId = 'case_test_001';
export const testers = Array.from(
  { length: 20 },
  (_, i) => 'pilot_' + String(i + 1).padStart(2, '0'),
);
export const players = [...testers, 'observer'];
export const budget = 1000;
// Wire hashes are independent of JSON object insertion order. Arrays retain order.
export const hash = (value: unknown) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : item,
      ),
    )
    .digest('hex');
export const iso = (ms: number) => new Date(ms).toISOString();
export const uid = () => 'op_' + randomUUID();
export class Rejection extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(code);
  }
}
export function requireThat(ok: unknown, code = 'E_INVALID', status = 400): asserts ok {
  if (!ok) throw new Rejection(status, code);
}
export const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^<>\p{Cc}]+$/u);
const localized = (max: number) => z.strictObject({ ru: label(max), en: label(max) });
const windowFields = {
  schemaVersion: z.literal(1),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
};
const sku = z.enum(
  commerceOffers()
    .filter((o) => o.listPrices?.length)
    .map((o) => o.productId),
);
const audience = z.enum(['all_players', 'staff_testers']);
const card = { ...windowFields, title: localized(80), body: localized(380), audience };
const reward = z.strictObject({
  currency: z.literal('warrants'),
  perAccount: z.int().min(1).max(100),
  maxRecipients: z.int().min(1).max(10000),
  ceiling: z.int().min(1).max(100000),
});
export const operation = z
  .discriminatedUnion('kind', [
    z.strictObject({
      ...windowFields,
      kind: z.literal('promotion'),
      sku,
      title: label(70),
      segment: z.enum(['everyone', 'buyers', 'new_buyers', ...testers]),
      extra: z.int().min(1).max(500),
      threshold: z.int().min(1).max(20),
    }),
    z.strictObject({
      ...windowFields,
      kind: z.literal('listing'),
      sku,
      enabled: z.boolean(),
      priceMinor: z.int().min(1).max(10000000),
    }),
    z.strictObject({
      ...card,
      kind: z.literal('announcement'),
      pinned: z.boolean(),
      action: z.enum(['none', 'mailbox', 'matches']),
    }),
    z.strictObject({
      ...windowFields,
      kind: z.literal('compensation'),
      subject: localized(120),
      audienceRef: z.literal('test_incident_20'),
      reward,
    }),
    z.strictObject({
      ...card,
      kind: z.literal('event'),
      condition: z.enum(['eligible_pvp_finish', 'eligible_pvp_win']),
      windowRule: z.literal('created_and_joined'),
      settleAfterEnd: z.literal(true),
      oncePerAccount: z.literal(true),
      reward,
    }),
    z.strictObject({
      ...windowFields,
      kind: z.literal('feature'),
      key: z.enum(['hub_event_tile', 'hub_news_pin']),
      enabled: z.boolean(),
      cohortPercent: z.int().min(0).max(100),
      audience,
    }),
    z.strictObject({
      ...windowFields,
      kind: z.literal('rotation'),
      mapId: z.enum(['ffa-20', 'ffa-50']),
      speed: z.literal(12),
      botFillPercent: z.int().min(0).max(35),
      entryHours: z.int().min(1).max(96),
      appliesTo: z.literal('new_matches'),
      seriesId: z.string().regex(/^[a-z][a-z0-9_-]{2,63}$/),
    }),
  ])
  .refine(
    (c) =>
      Date.parse(c.startsAt) < Date.parse(c.endsAt) &&
      !(c.kind === 'promotion' && c.segment === 'new_buyers' && c.threshold > 1) &&
      (!('reward' in c) || c.reward.perAccount * c.reward.maxRecipients <= c.reward.ceiling),
  );
export type Config = z.infer<typeof operation>;
export type Phase =
  'draft' | 'review' | 'scheduled' | 'running' | 'settling' | 'completed' | 'cancelled' | 'paused';
export type Scope = 'all' | 'display' | 'grants';
export interface Preview {
  id: string;
  revision: number;
  digest: string;
  expiresAt: string;
  audience: { count: number; snapshotHash: string };
  maximumWarrants: number;
  warnings: string[];
}
export interface Plan {
  id: string;
  config: Config;
  revision: number;
  version: number;
  state: Phase;
  updatedAt: string;
  author: Role;
  preview?: Preview;
  signature?: string;
  publisher?: Role;
  targets: string[];
  reserved: number;
  pause?: { prior: Phase; scope: Scope };
  hidden: boolean;
  participants: Record<string, string[]>;
  earned: string[];
  delivered: string[];
}
export interface Wallet {
  mailbox: AccountMail[];
  warrants: number;
}
export interface TestMatch {
  id: string;
  createdAt: number;
  series: string;
  rotation?: Extract<Config, { kind: 'rotation' }>;
  joined: Record<string, number>;
  results: Record<string, 'win' | 'loss' | 'inactive'>;
}
export interface World {
  shop?: Simulation;
  matches: TestMatch[];
  revision: number;
  safety: { version: number; frozen: boolean; updatedAt: string };
  plans: Plan[];
  wallets: Record<string, Wallet>;
}
export function initial(now: number): World {
  return {
    matches: [],
    revision: 1,
    safety: { version: 1, frozen: false, updatedAt: iso(now) },
    plans: [],
    wallets: Object.fromEntries(players.map((id) => [id, { mailbox: [], warrants: 0 }])),
  };
}
export function recipients(c: Config, id: string) {
  if (c.kind === 'promotion')
    return testers.filter((id) => !testers.includes(c.segment) || c.segment === id);
  const pool = 'audience' in c && c.audience === 'all_players' ? players : testers;
  if (c.kind !== 'feature') return [...pool];
  return pool.filter(
    (p) => (parseInt(hash([id, p]).slice(0, 8), 16) / 2 ** 32) * 100 < c.cohortPercent,
  );
}
export function digest(p: Plan) {
  return hash([
    'pilot',
    caseId,
    1,
    p.id,
    p.revision,
    p.author,
    p.config,
    p.targets,
    p.preview?.id,
    p.preview?.expiresAt,
    p.preview?.maximumWarrants,
  ]);
}
export function seal(p: Plan, key: Buffer) {
  return createHmac('sha256', key)
    .update(JSON.stringify([digest(p), p.publisher, 'approve']))
    .digest('hex');
}
export function verified(p: Plan, key: Buffer) {
  return (
    p.publisher === 'publisher' &&
    p.author !== p.publisher &&
    p.preview?.digest === digest(p) &&
    p.signature === seal(p, key)
  );
}
export function touch(p: Plan, now: number) {
  p.version++;
  p.updatedAt = iso(now);
}
export function summary(p: Plan) {
  const { id, version, revision, state, updatedAt } = p;
  return { id, version, revision, state, updatedAt, kind: p.config.kind };
}
export function details(p: Plan) {
  return {
    summary: summary(p),
    caseId,
    config: p.config,
    preview: p.preview,
    hidden: p.hidden,
    pauseScope: p.pause?.scope,
  };
}
export function report(world: World, p: Plan, now: number) {
  const claimed = p.delivered.filter((id) =>
    world.wallets[id]?.mailbox.some((m) => m.id === p.id && m.claimedAt !== undefined),
  ).length;
  return {
    planned: p.targets.length,
    delivered: p.delivered.length,
    claimed,
    failed:
      p.config.kind === 'compensation' && p.state === 'completed'
        ? p.targets.length - p.delivered.length
        : 0,
    reservedWarrants: p.reserved,
    creditedWarrants: claimed * ('reward' in p.config ? p.config.reward.perAccount : 0),
    asOf: iso(now),
  };
}
