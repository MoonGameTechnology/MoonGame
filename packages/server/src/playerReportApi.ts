import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Measure, MeasureStore } from './reportMeasures';
import { detach } from './detach';
import type { MatchRoom } from './matchRoom';
import type { Identity } from './matchApi';
import type { AccountStore, UserStore } from './store/types';
import { slidingWindowIpLimiter } from './rateLimit';

type StaffResult = { status: number; data: unknown };
type Intake = (
  path: '/mine' | '/submit' | '/pending' | '/ack',
  body: Record<string, unknown>,
) => Promise<StaffResult>;
interface Deps {
  tournaments?: Set<string>;
  save?: (snapshot: import('./store').MatchSnapshot) => Promise<void>;
  identify(request: FastifyRequest): Promise<Identity | null>;
  seats: Pick<AccountStore, 'seatedNicks'>;
  users: Pick<UserStore, 'findUser'>;
  room(id: string): MatchRoom | null | undefined | Promise<MatchRoom | null | undefined>;
  intake?: Intake;
  measures?: MeasureStore;
}
export function reportIntake(socketPath: string): Intake {
  return (path, body) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          agent: false,
          method: 'POST',
          socketPath,
          path,
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(2500),
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('error', reject);
          res.on('data', (chunk: string) => {
            text += chunk;
            if (text.length > 32_768) req.destroy(Error('E_UNAVAILABLE'));
          });
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode ?? 503, data: JSON.parse(text) as unknown });
            } catch {
              reject(Error('E_UNAVAILABLE'));
            }
          });
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
}
export function registerPlayerReports(app: FastifyInstance, deps: Deps): void {
  const socket = process.env.REPORT_INTAKE_SOCKET;
  const intake = deps.intake ?? (socket ? reportIntake(socket) : undefined);
  if (!intake) return;
  if (deps.measures) {
    const ledger = deps.measures;
    let busy = false;
    const sync = async () => {
      if (busy) return;
      busy = true;
      try {
        const pending = await intake('/pending', {});
        if (pending.status !== 200) return;
        const actions = (pending.data as { actions: Measure[] }).actions;
        if (!Array.isArray(actions) || actions.length > 25) return;
        const ids = [];
        for (const m of actions) {
          if (
            typeof m.id !== 'string' ||
            typeof m.target !== 'string' ||
            !Number.isSafeInteger(m.at) ||
            !['warning', 'mute1h', 'mute24h', 'withdrawn'].includes(m.measure)
          )
            throw Error('E_REPORT_ACTION');
          await ledger.apply(m);
          ids.push({ id: m.id, measure: m.measure });
        }
        if (ids.length) await intake('/ack', { ids });
      } finally {
        busy = false;
      }
    };
    // Delivery is at-least-once; Game receipts are idempotent and keep working while Staff is offline.
    const poll = () => detach('report decision delivery', sync());
    const timer = setInterval(poll, 30_000);
    timer.unref();
    poll();
    app.addHook('onClose', async () => {
      clearInterval(timer);
    });
  }
  const perMinute = (max: number) =>
    slidingWindowIpLimiter({ now: Date.now, max, windowMs: 60_000 });
  const ipLimited = perMinute(120);
  const readLimited = perMinute(30);
  const writeLimited = perMinute(30);
  // Fastify resolves the client through the configured trusted proxy. Reject before
  // body parsing and token lookup, including callers without a usable account.
  const onRequest = async (req: FastifyRequest, reply: FastifyReply) => {
    if (ipLimited(req.ip))
      return reply.header('Retry-After', '60').code(429).send({ error: 'E_RATE_LIMIT' });
  };
  app.get('/me/reports', { onRequest }, async (req, reply) => {
    const who = await deps.identify(req);
    if (!who) return reply.code(401).send({ error: 'E_UNAUTHORIZED' });
    if (readLimited(who.accountId))
      return reply.header('Retry-After', '60').code(429).send({ error: 'E_RATE_LIMIT' });
    const offset = Number((req.query as { offset?: string }).offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const [cases, ledger] = await Promise.allSettled([
      intake('/mine', { reporter: who.accountId, offset }),
      deps.measures?.own(who.accountId) ?? Promise.resolve([]),
    ]);
    const reportsUnavailable = cases.status === 'rejected' || cases.value.status !== 200;
    const measuresUnavailable = ledger.status === 'rejected';
    if (reportsUnavailable && (measuresUnavailable || !deps.measures))
      return reply.code(503).send({ error: 'E_UNAVAILABLE' });
    const reports =
      !reportsUnavailable && cases.status === 'fulfilled'
        ? (cases.value.data as { reports: unknown[] }).reports
        : [];
    const measures =
      ledger.status === 'fulfilled'
        ? ledger.value.map(({ id, measure, reason, at }) => ({ id, measure, reason, at }))
        : [];
    return reply.header('Cache-Control', 'no-store').send({
      reports,
      measures,
      reportsUnavailable,
      measuresUnavailable,
    });
  });
  app.get('/matches/:id/referee', { onRequest }, async (req, reply) => {
    const who = await deps.identify(req);
    const { id } = req.params as { id: string };
    if (!who) return reply.code(401).send({ error: 'E_UNAUTHORIZED' });
    return { enabled: !!deps.tournaments?.has(id) };
  });
  app.post('/matches/:id/reports', { bodyLimit: 4096, onRequest }, async (req, reply) => {
    const who = await deps.identify(req);
    if (!who) return reply.code(401).send({ error: 'E_UNAUTHORIZED' });
    if (writeLimited(who.accountId))
      return reply.header('Retry-After', '60').code(429).send({ error: 'E_RATE_LIMIT' });
    const { id: match } = req.params as { id: string };
    const {
      seat,
      nick,
      request,
      reason,
      detail = '',
      messageId,
    } = (req.body ?? {}) as Record<string, unknown>;
    if (
      match.length > 128 ||
      typeof seat !== 'string' ||
      seat.length > 128 ||
      typeof nick !== 'string' ||
      !nick ||
      nick.length > 80 ||
      typeof request !== 'string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(request) ||
      typeof reason !== 'string' ||
      !['abuse', 'callsign', 'cheating', 'other'].includes(reason) ||
      typeof detail !== 'string' ||
      detail.length > 600 ||
      (!detail.trim() && !messageId) ||
      (messageId !== undefined &&
        (typeof messageId !== 'string' || !messageId || messageId.length > 160))
    )
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    try {
      // One authoritative roster read binds both accounts to this encounter. The expected
      // nick prevents a stale card from reporting the next occupant of the same seat.
      const seats = await deps.seats.seatedNicks(match);
      const mine = seats.find((s) => s.nick.toLowerCase() === who.login.toLowerCase());
      const them = seats.find(
        (s) => s.playerId === seat && s.nick.toLowerCase() === nick.toLowerCase(),
      );
      if (!mine || !them || mine.playerId === them.playerId)
        return reply.code(403).send({ error: 'E_FORBIDDEN' });
      const user = await deps.users.findUser(them.nick);
      if (!user || user.userId === who.accountId)
        return reply.code(403).send({ error: 'E_FORBIDDEN' });
      let evidence = null;
      if (typeof messageId === 'string') {
        const room = await deps.room(match);
        evidence = await room?.reportEvidence(
          mine.playerId,
          who.accountId,
          seat,
          user.userId,
          messageId,
        );
        if (!evidence) return reply.code(400).send({ error: 'E_REPORT_EVIDENCE' });
      }
      if ((req.body as { referee?: boolean }).referee === true) {
        if (!deps.tournaments?.has(match) || !deps.save) return reply.code(403).send({ error: 'E_FORBIDDEN' });
        const room = await deps.room(match);
        if (!room) return reply.code(404).send({ error: 'E_NO_MATCH' });
        const accepted = await room.referee({
          action: 'report', actor: mine.nick, seat, nick: them.nick, request,
          tenure: room.state.players[seat]?.claimedAt,
          reason: detail.trim() + (evidence ? ' «' + evidence.text + '»' : ''),
        }, undefined, deps.save);
        return accepted ? { id: request } : reply.code(409).send({ error: 'E_REPORT_CONFLICT' });
      }
      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify([match, seat, user.userId, reason, detail.trim(), messageId ?? null]),
        )
        .digest('hex');
      const result = await intake('/submit', {
        reporter: who.accountId,
        target: user.userId,
        nick: them.nick,
        match,
        request,
        fingerprint,
        reason,
        detail: detail.trim(),
        evidence,
      });
      return reply.header('Cache-Control', 'no-store').code(result.status).send(result.data);
    } catch {
      return reply.code(503).send({ error: 'E_UNAVAILABLE' });
    }
  });
}
