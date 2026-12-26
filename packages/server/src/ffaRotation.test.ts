import type { MatchSummary } from '@void/protocol';
import { Pool } from 'pg';
import { confirmInvite, invitation, nextInvite } from './ffaInvites';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sweepFfaRotation,
  rotationSettings,
  rotationAllowsBotArrivals,
  type RotationHost,
  type RotationMap,
  type RotationRoom,
} from './ffaRotation';
import { migrate, PostgresAccountStore } from './store/postgres';

describe.skipIf(!process.env.DATABASE_URL)('public FFA rotation in PostgreSQL', () => {
  const small = '10000020',
    large = '10000050';
  let pool: Pool;
  let accounts: PostgresAccountStore;
  const rooms = new Map<string, RotationRoom>();
  function room(map: RotationMap): RotationRoom {
    return {
      mapId: map,
      capacity: Number(map.slice(4)),
      scale: 12,
      entryOpen: true,
      ended: false,
      peers: 0,
      claimed: [],
    };
  }
  async function save(id: string) {
    const current = rooms.get(id)!;
    const players = Object.fromEntries(current.claimed.map((key) => [key, { seated: true }]));
    await pool.query(
      `INSERT INTO matches(id,data_version,seq,status,state,clock)
      VALUES ($1,'test',0,'ongoing',$2,$3) ON CONFLICT(id) DO UPDATE SET state=excluded.state`,
      [
        id,
        JSON.stringify({ mapId: current.mapId, players, match: { darkFog: current.explore } }),
        JSON.stringify({ timeScale: current.scale }),
      ],
    );
  }
  async function bot(id: string, player: string) {
    const login = 'bot-' + id + '-' + player;
    await pool.query(
      'INSERT INTO bot_roster_identities(id,login,portrait,seed) VALUES($1,$1,1,1)',
      [login],
    );
    await pool.query(
      "INSERT INTO bot_roster_matches VALUES($1,'active',NULL) ON CONFLICT DO NOTHING",
      [id],
    );
    await pool.query(
      'INSERT INTO bot_roster_assignments(match_id,player_id,bot_id,assigned_at) VALUES($1,$2,$3,0)',
      [id, player, login],
    );
    await accounts.resolveSeat(id, login, [player]);
    rooms.get(id)!.claimed.push(player);
  }
  const host: RotationHost = {
    room: (id) => rooms.get(id),
    async create(id, map, settings) {
      rooms.set(id, { ...room(map), ...settings });
      await save(id);
    },
    flush: save,
    stopAndFlush: save,
    forget: (id) => {
      rooms.delete(id);
    },
    async fill(id) {
      const current = rooms.get(id)!;
      await bot(id, 'p' + (current.claimed.length + 1));
    },
  };
  async function seed(map: RotationMap, id: string) {
    await host.create(id, map, { scale: 12, explore: false });
    await pool.query("INSERT INTO ffa_rotation VALUES ($1,1,$2,'live')", [map, id]);
  }
  const generations = async (map: RotationMap) =>
    (
      await pool.query(
        'SELECT generation,match_id,phase FROM ffa_rotation WHERE map_id=$1 ORDER BY generation',
        [map],
      )
    ).rows;

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await migrate(pool);
    accounts = new PostgresAccountStore(pool);
  });
  beforeEach(async () => {
    rooms.clear();
    await pool.query(
      'TRUNCATE ffa_rotation,seats,receipts,matches,bot_roster_identities,bot_roster_matches CASCADE',
    );
  });
  afterAll(async () => {
    await pool?.end();
  });

  it('starts only when opted in, staggers the second series and never enrolls manual rooms', async () => {
    await host.create(small, 'ffa-20', { scale: 8, explore: false });
    await sweepFfaRotation(pool, host);
    expect(await generations('ffa-14')).toEqual([]);
    await Promise.all([sweepFfaRotation(pool, host, true), sweepFfaRotation(pool, host, true)]);
    const first = await generations('ffa-14');
    expect(first).toHaveLength(1);
    expect(rooms.get(first[0].match_id)).toMatchObject({ scale: 4, explore: false });
    expect(await generations('ffa-20')).toEqual([]);
    await pool.query("UPDATE ffa_rotation SET opened_at=now()-interval '48 hours'");
    await sweepFfaRotation(pool, host, true);
    const second = await generations('ffa-20');
    expect(second).toHaveLength(1);
    expect(second[0].match_id).not.toBe(small);
    expect(rooms.get(second[0].match_id)).toMatchObject({ scale: 8, explore: true });
    rooms.get(first[0].match_id)!.entryOpen = false;
    await sweepFfaRotation(pool, host, true);
    const next = await generations('ffa-14');
    expect(next.map((row) => row.phase)).toEqual(['purged', 'live']);
    expect(rooms.get(next[1].match_id)).toMatchObject({ scale: 8, explore: true });
    expect(await generations('ffa-20')).toEqual(second);
    expect(await generations('ffa-50')).toEqual([]);
    const available = [
      {
        matchId: second[0].match_id,
        mapId: 'ffa-20',
        rules: { timeScale: 8, darkFog: true },
        players: { seated: 0, capacity: 20 },
        status: 'ongoing',
        entryOpen: true,
        entryClosesInMs: 120000,
      },
    ] as MatchSummary[];
    expect((await nextInvite(pool, available, false))?.text).toContain(
      'FFA-20 · ×8 · Exploration on',
    );
  });

  it.each([
    ['ffa-20', small, 20],
    ['ffa-14', large, 14],
  ] as const)(
    '%s opens exactly one successor when full, even across competing sweeps and the subsequent deadline',
    async (map, id, n) => {
      await seed(map, id);
      const other = map === 'ffa-20' ? 'ffa-50' : 'ffa-20';
      await seed(other, '12345678');
      await pool.query(
        "INSERT INTO seats(room,nick,player_id) SELECT $1,'human'||i,'p'||i FROM generate_series(1,$2::int) i",
        [id, n - 1],
      );
      await bot(id, 'p' + n);
      await Promise.all([sweepFfaRotation(pool, host), sweepFfaRotation(pool, host)]);
      const rows = await generations(map);
      expect(rows.map((r) => r.phase)).toEqual(['live', 'live']);
      expect(rooms.get(rows[1]!.match_id)).toMatchObject({
        mapId: map,
        capacity: n,
        ...rotationSettings(map, 2),
      });
      rooms.get(id)!.entryOpen = false;
      await sweepFfaRotation(pool, host);
      expect(await generations(map)).toEqual(rows);
      expect(await generations(other)).toHaveLength(1);
      expect(rooms.has(id)).toBe(true);
    },
  );

  it('publishes only once after both lobby and snapshot admit new players', async () => {
    await sweepFfaRotation(pool, host, true);
    const id = (await generations('ffa-14'))[0].match_id;
    const lobby = {
      matchId: id,
      mapId: 'ffa-14',
      rules: { timeScale: 4 },
      players: { seated: 0, capacity: 14 },
      status: 'ongoing',
      entryOpen: true,
      entryClosesInMs: 120000,
    } as MatchSummary;
    for (const change of [
      { matchId: 'manual' },
      { rules: { timeScale: 4, darkFog: true } },
      { entryOpen: false },
      { entryClosesInMs: 1 },
      { players: { seated: 14, capacity: 14 } },
      { mapId: 'ffa-50' },
    ])
      expect(await nextInvite(pool, [{ ...lobby, ...change }], true)).toBeNull();
    await pool.query("UPDATE ffa_rotation SET phase='pending'");
    expect(await nextInvite(pool, [lobby], true)).toBeNull();
    await pool.query("UPDATE ffa_rotation SET phase='live'");
    await pool.query(
      "INSERT INTO seats(room,nick,player_id) SELECT $1,'name'||i,'p'||i FROM generate_series(1,14) i",
      [id],
    );
    expect(await nextInvite(pool, [lobby], true)).toBeNull();
    await pool.query('DELETE FROM seats WHERE room=$1', [id]);
    const preview = await nextInvite(pool, [lobby], false);
    expect(preview?.text).toContain('https://playaverion.com/game/' + id);
    const attempts = await Promise.all([
      nextInvite(pool, [lobby], true),
      nextInvite(pool, [lobby], true),
    ]);
    expect(attempts.filter(Boolean)).toEqual([preview]);
    await sweepFfaRotation(pool, host, true);
    expect(await nextInvite(pool, [lobby], true)).toBeNull();
    await confirmInvite(pool, id, 'buffer123');
    await confirmInvite(pool, id, 'buffer123');
    await expect(confirmInvite(pool, id, 'buffer456')).rejects.toThrow('E_INVITE_CLAIM');
  });

  it('fills only vacancies after expiry and preserves an offline human seat', async () => {
    await seed('ffa-50', large);
    const current = rooms.get(large)!;
    current.entryOpen = false;
    current.claimed.push('p1');
    await accounts.resolveSeat(large, 'human', ['p1']);
    await sweepFfaRotation(pool, host);
    await sweepFfaRotation(pool, host);
    expect(await accounts.seatOf(large, 'human')).toBe('p1');
    expect(current.claimed).toEqual(['p1', 'p2', 'p3']);
    expect(await generations('ffa-50')).toHaveLength(1);
  });

  it('purges only proven bot-only matches, releasing bots and fencing subsequent admission', async () => {
    await seed('ffa-20', small);
    await bot(small, 'p1');
    rooms.get(small)!.entryOpen = false;
    await seed('ffa-50', large);
    const ambiguous = rooms.get(large)!;
    ambiguous.entryOpen = false;
    ambiguous.claimed.push('p2'); // no recoverable identity
    await sweepFfaRotation(pool, host);
    expect((await generations('ffa-20')).map((r) => r.phase)).toEqual(['purged', 'live']);
    expect(rooms.has(small)).toBe(false);
    expect((await pool.query('SELECT id FROM matches WHERE id=$1', [small])).rows).toEqual([]);
    expect(
      (await pool.query('SELECT active FROM bot_roster_assignments WHERE match_id=$1', [small]))
        .rows,
    ).toEqual([{ active: false }]);
    expect(await accounts.resolveSeat(small, 'late', ['p1'])).toBe(null);
    expect(rooms.get(large)).toBe(ambiguous);
    expect(await generations('ffa-50')).toHaveLength(1);
  });

  it('reuses the reserved number when the first snapshot fails and completes after retry', async () => {
    await seed('ffa-20', small);
    rooms.get(small)!.entryOpen = false;
    const create = vi.fn(async (id: string, map: RotationMap) => {
      rooms.set(id, { ...room(map), ...rotationSettings('ffa-20', 2) });
      throw new Error('test failure');
    });
    await sweepFfaRotation(pool, { ...host, create });
    const reserved = (await generations('ffa-20'))[1]!;
    expect(reserved.phase).toBe('pending');
    await sweepFfaRotation(pool, host);
    expect((await generations('ffa-20'))[1]).toEqual({ ...reserved, phase: 'live' });
    expect(
      (await pool.query('SELECT 1 FROM matches WHERE id=$1', [reserved.match_id])).rowCount,
    ).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('keeps an entering human whose uncommitted reservation overlaps closure', async () => {
    await seed('ffa-20', small);
    rooms.get(small)!.entryOpen = false;
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT 1 FROM ffa_rotation WHERE match_id=$1 FOR SHARE', [small]);
      await writer.query("INSERT INTO seats(room,nick,player_id) VALUES($1,'joining','p1')", [
        small,
      ]);
      const sweeping = sweepFfaRotation(pool, host);
      await writer.query('COMMIT');
      await sweeping;
    } finally {
      writer.release();
    }
    expect(await accounts.seatOf(small, 'joining')).toBe('p1');
    expect((await generations('ffa-20'))[0]!.phase).toBe('live');
  });
});

it('in-memory mode admits roster bots only in automatically seeded large FFA', async () => {
  for (const mapId of ['ffa-20', 'ffa-50']) {
    expect(await rotationAllowsBotArrivals(null, 'manual', mapId)).toBe(false);
    expect(await rotationAllowsBotArrivals(null, 'seeded', mapId, true)).toBe(true);
  }
  expect(await rotationAllowsBotArrivals(null, 'proto', 'duel-1', true)).toBe(false);
});

it('durable enrollment must match the match ID, map and eligible phase', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rowCount: 1 })
    .mockResolvedValueOnce({ rowCount: 0 });
  expect(await rotationAllowsBotArrivals({ query }, '10000020', 'ffa-20')).toBe(true);
  expect(await rotationAllowsBotArrivals({ query }, '10000021', 'ffa-20', true)).toBe(false);
  expect(query).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining("AND phase IN ('pending','live')"),
    ['10000020', 'ffa-20'],
  );
  expect(query).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining('WHERE match_id=$1 AND map_id=$2'),
    ['10000021', 'ffa-20'],
  );
});

it('alternates exploration and cycles speeds independently for both maps', () => {
  for (const [map, speeds] of [
    ['ffa-14', [4, 8, 12]],
    ['ffa-20', [8, 12, 4]],
  ] as const) {
    for (let i = 0; i < 13; i++) {
      expect(rotationSettings(map, i + 1)).toEqual({
        scale: speeds[i % 3],
        explore: (i % 2 === 0) === (map === 'ffa-20'),
      });
    }
  }
});

it('renders thirty different short English invitations with a separate translation', () => {
  const firstMonth = new Set<string>();
  for (const map_id of ['ffa-14', 'ffa-20'] as const) {
    const hooks = new Set<string>();
    for (let generation = 1; generation <= 30; generation++) {
      const { scale: speed, explore } = rotationSettings(map_id, generation);
      const post = invitation({ map_id, match_id: '12345678', speed, explore, generation });
      hooks.add(post.text.split('\n')[0]!);
      if (generation <= 15) firstMonth.add(post.text.split('\n')[0]!);
      expect(post.text.length).toBeLessThanOrEqual(280);
      expect(post.text).toContain(explore ? 'Exploration on' : 'Charted map');
      expect(post.text).not.toMatch(/[а-я]/i);
      expect(post.translation).toContain('Войти');
    }
    expect(hooks.size).toBe(30);
  }
  expect(firstMonth.size).toBe(30);
});
