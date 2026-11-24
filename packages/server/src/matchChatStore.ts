import { PgMeasures, MemoryMeasures, type MeasureStore } from './reportMeasures';
import { createHash } from 'node:crypto';
import type { ChatHistoryQuery, ChatMessage } from '@void/protocol';
import type { Pool } from 'pg';
import type { MatchStore } from './store/types';
import { detach } from './detach';
import { MATCH_ARCHIVE_MS } from './matchRegistry';

export const CHAT_PAGE_SIZE = 50;
const RECENT = 100;
export interface ChatEntry {
  message: ChatMessage;
  authorAccount?: string | null;
  recipientAccount?: string | null;
  sender: string;
  target: string | null;
  audience: string[];
}
export interface ChatReader {
  seat: string;
  coalitionId?: string;
  account?: string;
  key: string;
  current: string[];
  allies: string[];
}
export interface MatchChatStore {
  readonly measures?: MeasureStore;
  findMessage?(match: string, id: string): ChatEntry | undefined | Promise<ChatEntry | undefined>;
  append(
    match: string,
    entry: ChatEntry,
    author?: string,
    recipient?: string,
  ): void | Promise<void>;
  read(
    match: string,
    reader: ChatReader,
    thread?: ChatHistoryQuery,
  ): ChatEntry[] | Promise<ChatEntry[]>;
}
/** A claimed coalition seat belongs to the account that occupied it at send time. */
export function coalitionSeatKey(match: string, tenure: string, account?: string): string {
  if (!account) return tenure;
  return createHash('sha256').update(JSON.stringify([match, tenure, account])).digest('base64url');
}
export function readableChat(match: string, e: ChatEntry, r: ChatReader): boolean {
  if (e.message.channel === 'session') return true;
  if (e.message.from === r.seat && e.authorAccount && e.authorAccount !== r.account) return false;
  if (e.message.to === r.seat && e.recipientAccount && e.recipientAccount !== r.account)
    return false;
  if (!e.audience.includes(r.key) && !e.audience.includes(coalitionSeatKey(match, r.key, r.account))) return false;
  if (e.message.channel === 'dm') return r.current.includes(e.sender) && r.current.includes(e.target!);
  if (e.message.coalitionId !== r.coalitionId) return false;
  return r.coalitionId !== undefined || r.allies.includes(e.sender);
}
function threadOf(m: ChatMessage, seat: string): string {
  return m.channel === 'dm' ? 'dm:' + (m.from === seat ? m.to : m.from) : m.channel;
}
export class MemoryMatchChat implements MatchChatStore {
  readonly measures = new MemoryMeasures();
  private rooms = new Map<string, ChatEntry[]>();
  findMessage(match: string, id: string): ChatEntry | undefined {
    return this.rooms.get(match)?.find(e => e.message.id === id);
  }
  append(match: string, entry: ChatEntry, author?: string, recipient?: string): void {
    if (author && this.measures.muted(author)) throw Error('E_CHAT_MUTED');
    const rows = this.rooms.get(match) ?? [];
    rows.push({ ...entry, authorAccount: author, recipientAccount: recipient });
    this.rooms.set(match, rows);
  }
  read(match: string, reader: ChatReader, thread?: ChatHistoryQuery): ChatEntry[] {
    const visible = (this.rooms.get(match) ?? []).filter((e) => readableChat(match, e, reader));
    if (thread) {
      const key = thread.channel === 'dm' ? 'dm:' + thread.to : thread.channel;
      const rows = visible.filter((e) => threadOf(e.message, reader.seat) === key);
      const end = thread.before
        ? rows.findIndex((e) => e.message.id === thread.before)
        : rows.length;
      return end <= 0 ? [] : rows.slice(Math.max(0, end - CHAT_PAGE_SIZE - 1), end);
    }
    const last = new Map(visible.map((e) => [threadOf(e.message, reader.seat), e]));
    const keep = new Set([...last.values(), ...visible.slice(-RECENT)]);
    return visible.filter((e) => keep.has(e));
  }
  forgetSeat(match: string, seat: string): void {
    const rows = this.rooms.get(match);
    if (rows)
      this.rooms.set(
        match,
        rows.filter(
          (e) => e.message.channel !== 'dm' || (e.message.from !== seat && e.message.to !== seat),
        ),
      );
  }
  async pruneEnded(before: number, matches: MatchStore): Promise<void> {
    const ids = [...this.rooms.keys()];
    if (!ids.length || !matches.archiveMetadata) return;
    for (const row of await matches.archiveMetadata(ids, 0))
      if (row.endedAt <= before) this.rooms.delete(row.matchId);
  }
}

export class PostgresMatchChat implements MatchChatStore {
  readonly measures: PgMeasures;
  constructor(private readonly pool: Pool) { this.measures=new PgMeasures(pool); }
  async findMessage(match: string, id: string): Promise<ChatEntry | undefined> {
    return (await this.pool.query<ChatEntry>(`SELECT message,sender_key AS sender,target_key AS target,audience,
      author_account AS "authorAccount",recipient_account AS "recipientAccount" FROM match_chat WHERE match_id=$1 AND message_id=$2`, [match,id])).rows[0];
  }
  async append(match: string, e: ChatEntry, author?: string, recipient?: string): Promise<void> {
    const saved=await this.pool.query(
      `INSERT INTO match_chat(match_id, message_id, from_seat, to_seat, channel, message,
          sender_key, target_key, audience, author_account, recipient_account)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,
         COALESCE($10,(SELECT u.id FROM seats s JOIN users u ON u.login=s.nick WHERE s.room=$1 AND s.player_id=$3)),
         COALESCE($11,(SELECT u.id FROM seats s JOIN users u ON u.login=s.nick WHERE s.room=$1 AND s.player_id=$4))
       WHERE NOT EXISTS (SELECT 1 FROM report_measures WHERE target=COALESCE($10,(SELECT u.id FROM seats s JOIN users u ON u.login=s.nick WHERE s.room=$1 AND s.player_id=$3))
         AND measure IN ('mute1h','mute24h') AND mute_until>EXTRACT(EPOCH FROM clock_timestamp())*1000)`,
      [
        match,
        e.message.id,
        e.message.from,
        e.message.to ?? null,
        e.message.channel,
        e.message,
        e.sender,
        e.target,
        e.audience,
        author ?? null,
        recipient ?? null,
      ],
    );
    if (!saved.rowCount) throw Error('E_CHAT_MUTED');
  }
  async read(match: string, r: ChatReader, thread?: ChatHistoryQuery): Promise<ChatEntry[]> {
    // The cursor is an opaque id from THIS visible conversation. Never expose a
    // global sequence whose gaps could reveal somebody else's private activity.
    const visible = `match_id=$1 AND (channel='session' OR
      (audience && $2::text[]
        AND (from_seat<>$5 OR author_account IS NULL OR author_account=$6)
        AND (to_seat IS DISTINCT FROM $5 OR recipient_account IS NULL OR recipient_account=$6) AND
        ((channel='coalition' AND (message->>'coalitionId') IS NOT DISTINCT FROM $7::text
           AND ($7 IS NOT NULL OR sender_key=ANY($4::text[]))) OR
         (channel='dm' AND sender_key=ANY($3::text[]) AND target_key=ANY($3::text[])))))`;
    const args: unknown[] = [match, [r.key, coalitionSeatKey(match, r.key, r.account)], r.current, r.allies, r.seat, r.account ?? null, r.coalitionId ?? null];
    const cols =
      'ordinal,message,sender_key AS sender,target_key AS target,audience,author_account AS "authorAccount",recipient_account AS "recipientAccount"';
    let sql: string;
    if (thread) {
      const filter = `${visible} AND channel=$8 AND ($8<>'dm' OR
        (from_seat=$5 AND to_seat=$9) OR (to_seat=$5 AND from_seat=$9))`;
      args.push(thread.channel, thread.to ?? null, thread.before ?? null, CHAT_PAGE_SIZE + 1);
      sql = `SELECT * FROM (SELECT ${cols} FROM match_chat WHERE ${filter}
        AND ($10::text IS NULL OR ordinal < (SELECT ordinal FROM match_chat WHERE message_id=$10 AND ${filter}))
        ORDER BY ordinal DESC LIMIT $11) AS page ORDER BY ordinal`;
    } else {
      // Send the normal reconnect window and one preview for older conversations.
      args.push(RECENT);
      sql = `WITH recent AS (SELECT ${cols} FROM match_chat WHERE ${visible} ORDER BY ordinal DESC LIMIT $8),
        previews AS (SELECT DISTINCT ON (channel,partner) ${cols},channel,
          CASE WHEN channel='dm' THEN CASE WHEN from_seat=$5 THEN to_seat ELSE from_seat END END AS partner
          FROM match_chat WHERE ${visible} ORDER BY channel,partner,ordinal DESC)
        SELECT DISTINCT ON (ordinal) * FROM
          (SELECT * FROM recent UNION ALL SELECT ordinal,message,sender,target,audience,"authorAccount","recipientAccount" FROM previews) AS merged
        ORDER BY ordinal`;
    }
    return (await this.pool.query<ChatEntry>(sql, args)).rows;
  }
  async pruneEnded(before: number): Promise<void> {
    await this.measures.prune();
    await this.pool.query(
      `DELETE FROM match_chat c USING matches m
      WHERE c.match_id=m.id AND m.status='ended' AND m.ended_at <= $1`,
      [new Date(before)],
    );
  }
}

// Both official hosts use the same retention period as their archive viewer.
export function startChatPruning(
  store: MemoryMatchChat | PostgresMatchChat,
  matches: MatchStore,
): () => void {
  let busy = false;
  const sweep = async () => {
    if (busy) return;
    busy = true;
    try {
      await store.pruneEnded(Date.now() - MATCH_ARCHIVE_MS, matches);
    } finally {
      busy = false;
    }
  };
  const run = () => detach('match chat expiry', sweep());
  const timer = setInterval(run, 60_000);
  timer.unref();
  run();
  return () => clearInterval(timer);
}
