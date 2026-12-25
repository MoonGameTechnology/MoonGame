import { z } from 'zod';
import {
  budget,
  caseId,
  details,
  digest,
  hash,
  iso,
  label,
  operation,
  recipients,
  requireThat,
  seal,
  touch,
  uid,
  verified,
  type Plan,
  type Role,
  type World,
} from './model';

const reason = label(220);
const change = z.strictObject({ reason, operation });
const create = change.extend({ caseId: z.literal(caseId) });
const note = z.strictObject({ reason });
const approval = note.extend({ previewId: label(64), digest: z.string().regex(/^[0-9a-f]{64}$/) });
const pause = note.extend({ scope: z.enum(['display', 'grants', 'all']).default('all') });
export const roles = {
  create: 'editor',
  revise: 'editor',
  preview: 'editor',
  approve: 'publisher',
  pause: 'responder',
  resume: 'publisher',
  cancel: 'publisher',
  freeze: 'responder',
  unfreeze: 'security_owner',
} as const;
export type Action = keyof typeof roles;
export interface Command {
  actor: Role;
  action: Action;
  id: string;
  version?: number;
  body: unknown;
  key: string;
}
export function lookup(w: World, id: string) {
  const p = w.plans.find((item) => item.id === id);
  requireThat(p, 'E_NOT_FOUND', 404);
  return p;
}
function conflict(ok: unknown): asserts ok {
  requireThat(ok, 'E_CONFLICT', 409);
}
function checkBudget(w: World, p: Plan) {
  const c = p.config;
  let amount = 0;
  if ('reward' in c) {
    amount = p.targets.length * c.reward.perAccount;
    const spent = w.plans.reduce(
      (sum, o) =>
        sum +
        o.reserved +
        ('reward' in o.config ? o.delivered.length * o.config.reward.perAccount : 0),
      0,
    );
    requireThat(
      p.targets.length <= c.reward.maxRecipients &&
        amount <= c.reward.ceiling &&
        amount + spent <= budget,
      'E_BUDGET',
      409,
    );
  }
  for (const other of w.plans) {
    if (other === p || !other.signature || ['completed', 'cancelled'].includes(other.state))
      continue;
    const b = other.config;
    if (
      Date.parse(b.endsAt) <= Date.parse(c.startsAt) ||
      Date.parse(b.startsAt) >= Date.parse(c.endsAt)
    )
      continue;
    if ((c.kind === 'promotion' || c.kind === 'listing') && b.kind === c.kind && c.sku === b.sku)
      conflict(false);
    conflict(!(c.kind === 'feature' && b.kind === 'feature' && c.key === b.key));
    conflict(!(c.kind === 'rotation' && b.kind === 'rotation' && c.seriesId === b.seriesId));
  }
  return amount;
}
export function stop(w: World, now: number) {
  if (w.safety.frozen) return;
  w.safety = { version: w.safety.version + 1, frozen: true, updatedAt: iso(now) };
  for (const p of w.plans) {
    if (!['scheduled', 'running', 'settling', 'paused'].includes(p.state)) continue;
    p.pause = { prior: p.pause?.prior ?? p.state, scope: 'all' };
    p.state = 'paused';
    touch(p, now);
  }
}
export function apply(w: World, cmd: Command, now: number, key: Buffer) {
  const { actor, action, body } = cmd;
  requireThat(roles[action] === actor, 'E_FORBIDDEN', 403);
  if (action === 'freeze' || action === 'unfreeze') {
    requireThat(cmd.version === w.safety.version, 'E_STALE', 412);
    if (action === 'freeze') {
      note.parse(body);
      stop(w, now);
    } else {
      note.extend({ caseId: z.literal(caseId) }).parse(body);
      conflict(w.safety.frozen);
      w.safety = { version: w.safety.version + 1, frozen: false, updatedAt: iso(now) };
    }
    return { version: w.safety.version, data: w.safety };
  }
  conflict(!w.safety.frozen || action === 'cancel' || action === 'pause');
  if (action === 'create') {
    const c = create.parse(body).operation;
    requireThat(Date.parse(c.endsAt) > now);
    const p: Plan = {
      id: uid(),
      version: 1,
      revision: 1,
      author: actor,
      state: 'draft',
      updatedAt: iso(now),
      config: c,
      reserved: 0,
      targets: [],
      participants: {},
      earned: [],
      delivered: [],
      hidden: false,
    };
    w.plans.push(p);
    return { version: p.version, data: details(p) };
  }
  const p = lookup(w, cmd.id);
  requireThat(cmd.version === p.version, 'E_STALE', 412);
  const c = p.config;
  const expired = Date.parse(c.endsAt) <= now;
  switch (action) {
    case 'revise': {
      conflict(p.state === 'draft' || p.state === 'review');
      const next = change.parse(body).operation;
      requireThat(Date.parse(next.endsAt) > now);
      p.author = actor;
      p.config = next;
      p.state = 'draft';
      p.revision++;
      p.targets = [];
      delete p.preview;
      break;
    }
    case 'preview': {
      note.parse(body);
      conflict(!expired && (p.state === 'draft' || p.state === 'review'));
      p.targets = recipients(c, p.id);
      conflict(p.targets.length > 0 || c.kind === 'feature');
      const maximumWarrants = checkBudget(w, p);
      p.preview = {
        id: uid(),
        revision: p.revision,
        digest: '',
        expiresAt: iso(Math.min(now + 600000, Date.parse(c.endsAt))),
        audience: { count: p.targets.length, snapshotHash: hash(p.targets) },
        maximumWarrants,
        warnings:
          c.kind === 'promotion'
            ? [
                'Один бонус за окно на игрока. Сегмент проверяется при заказе. Множитель первого пакета действует на весь набор.',
              ]
            : c.kind === 'listing'
              ? ['Предложение доступно только при совпадении цены с каталогом RuStore.']
              : [],
      };
      p.preview.digest = digest(p);
      p.state = 'review';
      break;
    }
    case 'approve': {
      const proof = approval.parse(body);
      requireThat(actor !== p.author, 'E_FORBIDDEN', 403);
      conflict(
        p.state === 'review' &&
          p.preview &&
          proof.previewId === p.preview.id &&
          proof.digest === p.preview.digest &&
          digest(p) === proof.digest,
      );
      requireThat(Date.parse(p.preview.expiresAt) > now, 'E_PREVIEW_EXPIRED', 409);
      p.reserved = checkBudget(w, p);
      conflict(p.reserved === p.preview.maximumWarrants);
      p.publisher = actor;
      p.signature = seal(p, key);
      p.state = 'scheduled';
      break;
    }
    case 'pause': {
      const { scope } = pause.parse(body);
      conflict(['running', 'settling', 'scheduled', 'paused'].includes(p.state));
      if (scope === 'display') {
        conflict(c.kind === 'event' || c.kind === 'announcement');
        p.hidden = true;
      } else {
        conflict(scope === 'all' || 'reward' in c);
        p.pause = { prior: p.pause?.prior ?? p.state, scope: p.pause ? 'all' : scope };
        p.state = 'paused';
      }
      break;
    }
    case 'resume': {
      note.parse(body);
      conflict(
        (p.state === 'paused' ||
          (p.hidden && p.state !== 'completed' && p.state !== 'cancelled')) &&
          verified(p, key),
      );
      conflict(!expired || c.kind === 'event');
      if (p.pause) p.state = p.pause.prior;
      delete p.pause;
      p.hidden = false;
      break;
    }
    case 'cancel': {
      note.parse(body);
      conflict(['draft', 'review', 'scheduled', 'paused'].includes(p.state));
      // An accepted event participant retains the right to finish.
      if (c.kind === 'event' && Object.keys(p.participants).length) {
        p.state = 'settling';
        if (w.safety.frozen || p.pause) {
          p.state = 'paused';
          p.pause = { prior: 'settling', scope: 'all' };
        } else delete p.pause;
      } else {
        p.state = 'cancelled';
        p.reserved = 0;
        p.hidden = false;
        delete p.pause;
      }
      break;
    }
  }
  touch(p, now);
  return { version: p.version, data: action === 'preview' ? p.preview! : details(p) };
}
