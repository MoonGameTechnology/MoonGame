// Check documentation fixtures offline, without contacting the game or staff API.
import assert from 'node:assert/strict';
import { log } from 'node:console';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const schema = readJson('../schema/operation.schema.json');
const staff = readJson('../openapi-staff.json');
const game = readJson('../openapi-game.json');
const check = ajv.compile(schema);
const f = ajv.compile(game.components.schemas.Feed);
const sample = readJson('../examples/player-feed.json');
const { $schema: _dialect, ...embedded } = schema;
assert.deepEqual(embedded, staff.components.schemas.Operation);
const cases = [];
function test(label, ok) {
  assert.ok(ok, label);
  cases.push('OK  ' + label);
}
function valid(v) {
  if (!check(v)) return false;
  if (Date.parse(v.startsAt) >= Date.parse(v.endsAt)) return false;
  if (v.reward && v.reward.perAccount * v.reward.maxRecipients > v.reward.ceiling) return false;
  return true;
}
for (const k of ['announcement', 'compensation', 'feature', 'event', 'rotation']) {
  const v = readJson('../examples/' + k + '.json');
  test(k + ' / valid', v.kind === k && valid(v));
  test(k + ' / reject unknown field', !valid({ ...v, extra: 'x' }));
  test(k + ' / reject empty interval', !valid({ ...v, endsAt: v.startsAt }));
  test(k + ' / reject invalid UTC', !valid({ ...v, startsAt: 'invalid' }));
  test(k + ' / environment is not client input', !valid({ ...v, env: 'live' }));
}
const c = readJson('../examples/compensation.json');
const a = readJson('../examples/announcement.json');
const m = readJson('../examples/rotation.json');
const e = readJson('../examples/event.json');
test('budget cap', !valid({ ...c, reward: { ...c.reward, ceiling: 999 } }));
test('currency must be allowed', !valid({ ...c, reward: { ...c.reward, currency: 'other' } }));
test('reject HTML in title', !valid({ ...a, title: { ...a.title, ru: '<b>title</b>' } }));
test('action enum only', !valid({ ...a, action: 'other' }));
test('wrong map', !valid({ ...m, mapId: 'duel-1' }));
test('bot cap', !valid({ ...m, botFillPercent: 36 }));
test('no change to active matches', !valid({ ...m, appliesTo: 'running' }));
test('settle after deadline', !valid({ ...e, settleAfterEnd: false }));
test('one grant per event', !valid({ ...e, oncePerAccount: false }));
test('player feed', f(sample));
test('no audience in feed', !f({ ...sample, audienceRef: 'test_group' }));
test(
  'no internal fields on card',
  !f({ ...sample, cards: [{ ...sample.cards[0], caseId: 'test_case' }] }),
);
test(
  'only GET is public',
  Object.keys(game.paths).length === 1 && Object.keys(game.paths['/feed']).join('') === 'get',
);
test(
  'separate security schemes',
  !('PlayerSession' in staff.components.securitySchemes) &&
    !('StaffSession' in game.components.securitySchemes),
);
for (const [path, methods] of Object.entries(staff.paths))
  for (const [method, op] of Object.entries(methods)) {
    const headers = new Set(op.parameters.filter((x) => x.in === 'header').map((x) => x.name));
    test(method + ' ' + path + ' / role', !!op['x-required-role']);
    if (method !== 'get')
      test(
        op.operationId + ' / mutation headers',
        headers.has('Idempotency-Key') &&
          headers.has('X-CSRF-Token') &&
          (op.operationId === 'createDraft' || headers.has('If-Match')),
      );
    if (['approve', 'resume', 'cancel', 'unfreeze'].includes(op.operationId))
      test(op.operationId + ' / proof', headers.has('X-Approval-Proof'));
  }
log(cases.join('\n') + '\n' + cases.length + ' assertions passed. Offline artifacts only.');
