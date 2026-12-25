import { exercise, simulate } from './monetization';
import { DatabaseSync } from 'node:sqlite';
import { initial, iso, hash, uid, players, requireThat, type World } from './model';
import { apply, lookup, roles, stop, type Command } from './workflow';
import { enter, finish, rotation, runBatch } from './execution';

export class PilotStore {
  private readonly db: DatabaseSync;
  constructor(
    path: string,
    private readonly signingKey: Buffer,
    private readonly clock = Date.now,
  ) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
   PRAGMA busy_timeout=2000;
   CREATE TABLE IF NOT EXISTS simulation(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS commands(actor TEXT, request_key TEXT, digest TEXT, response TEXT, PRIMARY KEY(actor,request_key));
   CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY, operation TEXT, record TEXT, reason TEXT, revision TEXT);
  `);
    this.db
      .prepare('INSERT OR IGNORE INTO simulation VALUES(1,?)')
      .run(JSON.stringify(initial(clock())));
  }
  close() {
    this.db.close();
  }
  read(): World {
    const row = this.db.prepare('SELECT body FROM simulation WHERE id=1').get();
    return JSON.parse(String(row?.body));
  }
  private record(
    id: string,
    actor: string,
    action: string,
    version: number,
    reason = '',
    revision = '',
    outcome = 'allowed',
  ) {
    const entry = {
      at: iso(this.clock()),
      actorRef: actor,
      action,
      version,
      outcome,
      traceId: uid(),
    };
    this.db
      .prepare('INSERT INTO history(operation,record,reason,revision) VALUES(?,?,?,?)')
      .run(id, JSON.stringify(entry), reason, revision);
  }
  history(id: string) {
    return this.db
      .prepare('SELECT record FROM history WHERE operation=? ORDER BY seq DESC')
      .all(id)
      .map((row) => JSON.parse(String(row.record)) as unknown);
  }
  private write<T>(fn: (state: World, now: number) => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const w = this.read();
      const before = JSON.stringify(w);
      const result = fn(w, this.clock());
      if (before !== JSON.stringify(w)) {
        w.revision++;
        this.db.prepare('UPDATE simulation SET body=? WHERE id=1').run(JSON.stringify(w));
      }
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  command(cmd: Command, proof: () => boolean) {
    try {
      return this.write((w, now) => {
        requireThat(roles[cmd.action] === cmd.actor, 'E_FORBIDDEN', 403);
        const fingerprint = hash(cmd);
        const found = this.db
          .prepare('SELECT digest,response FROM commands WHERE actor=? AND request_key=?')
          .get(cmd.actor, cmd.key);
        if (found) {
          requireThat(found.digest === fingerprint, 'E_CONFLICT', 409);
          return JSON.parse(String(found.response)) as ReturnType<typeof apply>;
        }
        if (['approve', 'resume', 'cancel', 'unfreeze'].includes(cmd.action))
          requireThat(proof(), 'E_FORBIDDEN', 403);
        const result = apply(w, cmd, now, this.signingKey);
        const id = cmd.action === 'create' ? w.plans.at(-1)!.id : cmd.id;
        const revision =
          cmd.action === 'create' || cmd.action === 'revise'
            ? JSON.stringify(lookup(w, id).config)
            : '';
        this.record(
          id,
          cmd.actor,
          cmd.action,
          result.version,
          (cmd.body as { reason: string }).reason,
          revision,
        );
        this.db
          .prepare('INSERT INTO commands VALUES(?,?,?,?)')
          .run(cmd.actor, cmd.key, fingerprint, JSON.stringify(result));
        return result;
      });
    } catch (error) {
      this.record(cmd.id, cmd.actor, cmd.action, cmd.version ?? 1, '', '', 'denied');
      throw error;
    }
  }
  async dashboard(actor: string) {
    const world = this.read();
    const { report } = await simulate(world, this.signingKey, this.clock());
    this.record('monetization', actor, 'inspect', world.revision);
    return {
      ...report,
      audit: actor === 'auditor' ? this.history('monetization').slice(0, 40) : undefined,
    };
  }
  async exercise(actor: string, key: string, body: unknown) {
    try {
      requireThat(actor === 'editor', 'E_FORBIDDEN', 403);
      const input = exercise.parse(body);
      const fingerprint = hash(['monetization', actor, input]);
      const previous = () => {
        const row = this.db
          .prepare('SELECT digest,response FROM commands WHERE actor=? AND request_key=?')
          .get(actor, key);
        if (!row) return;
        requireThat(row.digest === fingerprint, 'E_CONFLICT', 409);
        return JSON.parse(String(row.response)) as { orderId: string };
      };
      const prior = previous();
      if (prior) return prior;
      const snapshot = this.read();
      const { shop } = await simulate(snapshot, this.signingKey, this.clock(), input);
      return this.write((w) => {
        const duplicate = previous();
        if (duplicate) return duplicate;
        requireThat(w.revision === snapshot.revision, 'E_CONFLICT', 409);
        w.shop = shop;
        const response = { orderId: shop.events.at(-1)!.orderId };
        this.record('monetization', actor, input.scenario, w.revision + 1, response.orderId);
        this.db
          .prepare('INSERT INTO commands VALUES(?,?,?,?)')
          .run(actor, key, fingerprint, JSON.stringify(response));
        return response;
      });
    } catch (error) {
      this.record('monetization', actor, 'exercise', 0, '', '', 'denied');
      throw error;
    }
  }
  emergencyStop() {
    this.write((w, now) => {
      stop(w, now);
      this.record('safety', 'local', 'freeze', w.safety.version);
    });
  }
  // Fixture authority. Only the local match driver can submit results.
  newMatch(id: string, series: string) {
    return this.write((w, now) => {
      requireThat(/^[a-z0-9_-]{1,64}$/.test(id) && /^[a-z0-9_-]{1,64}$/.test(series));
      const previous = w.matches.find((m) => m.id === id);
      if (previous) {
        requireThat(previous.series === series, 'E_CONFLICT', 409);
        return previous;
      }
      const match = {
        id,
        series,
        createdAt: now,
        rotation: rotation(w, series, now, this.signingKey),
        joined: {},
        results: {},
      };
      w.matches.push(match);
      return match;
    });
  }
  join(match: string, player: string) {
    this.write((w, now) => {
      const m = w.matches.find((item) => item.id === match);
      requireThat(m && players.includes(player));
      if (m.joined[player] !== undefined) return;
      m.joined[player] = now;
      enter(
        w,
        {
          match,
          player,
          createdAt: m.createdAt,
          firstJoinedAt: now,
          officialPvp: true,
          human: true,
        },
        now,
        this.signingKey,
      );
    });
  }
  result(match: string, player: string, result: string) {
    this.write((w) => {
      const m = w.matches.find((item) => item.id === match);
      requireThat(m && players.includes(player) && m.joined[player] !== undefined);
      requireThat(result === 'win' || result === 'loss' || result === 'inactive');
      requireThat(!m.results[player] || m.results[player] === result, 'E_CONFLICT', 409);
      m.results[player] = result;
      finish(w, match, player, result !== 'inactive', result === 'win', this.signingKey);
    });
  }
  tick() {
    this.write((w, now) => {
      const prior = w.plans.map((p) => p.version);
      runBatch(w, now, this.signingKey);
      w.plans.forEach((p, i) => {
        if (p.version !== prior[i]) this.record(p.id, 'worker', p.state, p.version);
      });
    });
  }
  claim(player: string, id: string) {
    return this.write((w, now) => {
      requireThat(players.includes(player), 'E_SESSION', 401);
      const wallet = w.wallets[player]!;
      const letter = wallet.mailbox.find((m) => m.id === id);
      requireThat(letter, 'E_NOT_FOUND', 404);
      if (letter.claimedAt === undefined) {
        const p = lookup(w, id);
        requireThat(
          p.delivered.includes(player) &&
            'reward' in p.config &&
            p.config.reward.perAccount === letter.warrants,
          'E_CONFLICT',
          409,
        );
        wallet.warrants += letter.warrants;
        letter.claimedAt = now;
        this.record(id, 'player', 'claim', p.version);
      }
      return { letter, warrants: wallet.warrants };
    });
  }
}
