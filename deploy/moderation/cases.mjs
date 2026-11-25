import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const DAY = 86_400_000;
export const reasons = ['abuse', 'callsign', 'cheating', 'other'];
export const states = ['new', 'review', 'upheld', 'dismissed'];
export class Refusal extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
export function refuse(status, code) {
  throw new Refusal(status, code);
}
export function openCases(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS cases (
      id TEXT PRIMARY KEY, reporter TEXT NOT NULL, target TEXT NOT NULL, match TEXT NOT NULL, nick TEXT NOT NULL,
      request TEXT NOT NULL, fingerprint TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL, evidence TEXT,
      state TEXT NOT NULL DEFAULT 'new', owner TEXT, decision TEXT, appeal_note TEXT, measure TEXT, delivered INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(reporter,request));
    CREATE TABLE IF NOT EXISTS request_receipts (reporter TEXT NOT NULL, request TEXT NOT NULL,
      case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE, PRIMARY KEY(reporter,request));
    CREATE INDEX IF NOT EXISTS case_queue ON cases(state,created,id);
    CREATE INDEX IF NOT EXISTS case_mine ON cases(reporter,created DESC);
    CREATE INDEX IF NOT EXISTS case_target ON cases(target,match,reason);
    CREATE INDEX IF NOT EXISTS case_duplicates ON cases(reporter,fingerprint);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS staff (name TEXT PRIMARY KEY, game_account TEXT NOT NULL, keyhash TEXT NOT NULL,
      otp BLOB NOT NULL, last_step INTEGER NOT NULL DEFAULT -1, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, staff TEXT NOT NULL REFERENCES staff(name), expires INTEGER NOT NULL);`);
  return db;
}
export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
const publicState =
  "CASE WHEN delivered=0 AND measure IS NOT NULL AND measure<>'none' THEN 'review' ELSE state END";
const publicCols = `id,match,nick,reason,${publicState} AS state,created,updated`;
const queueCols = 'id,match,nick,reason,state,owner,version,created,updated';
const audit = (db, id, actor, event, at) =>
  db
    .prepare('INSERT INTO events(case_id,actor,event,at) VALUES(?,?,?,?)')
    .run(id, actor, event, at);

export function submit(db, input, now = Date.now()) {
  return transaction(db, () => {
    const { reporter, target, match, nick, request, fingerprint, reason, detail, evidence } = input;
    const previous = db
      .prepare(
        `SELECT c.id,${publicState} AS state,c.fingerprint FROM request_receipts r JOIN cases c ON c.id=r.case_id WHERE r.reporter=? AND r.request=?`,
      )
      .get(reporter, request);
    if (previous) {
      if (previous.fingerprint !== fingerprint) refuse(409, 'E_REPORT_CONFLICT');
      return { id: previous.id, state: previous.state };
    }
    const duplicate = db
      .prepare(`SELECT id,${publicState} AS state FROM cases WHERE reporter=? AND fingerprint=?`)
      .get(reporter, fingerprint);
    const receipt = db.prepare(
      'INSERT INTO request_receipts(reporter,request,case_id) VALUES(?,?,?)',
    );
    if (duplicate) {
      // Bound alias storage as well as the number of distinct complaints.
      const aliases = db
        .prepare('SELECT count(*) n FROM request_receipts WHERE case_id=?')
        .get(duplicate.id).n;
      if (aliases >= 30) refuse(429, 'E_RATE_LIMIT');
      receipt.run(reporter, request, duplicate.id);
      return duplicate;
    }
    if (reporter === target) refuse(400, 'E_BAD_REQUEST');
    const usage = db
      .prepare(
        `
      SELECT count(*) AS daily, count(*) FILTER (WHERE created>?) AS recent,
             count(*) FILTER (WHERE target=?) AS against_target
      FROM cases WHERE reporter=? AND created>?
    `,
      )
      .get(now - 10 * 60_000, target, reporter, now - DAY);
    if (usage.daily >= 10 || usage.recent >= 3 || usage.against_target >= 2)
      refuse(429, 'E_RATE_LIMIT');
    const id = randomUUID();
    db.prepare(
      'INSERT INTO cases(id,reporter,target,match,nick,request,fingerprint,reason,detail,evidence,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      reporter,
      target,
      match,
      nick,
      request,
      fingerprint,
      reason,
      detail,
      evidence ? JSON.stringify(evidence) : null,
      now,
      now,
    );
    receipt.run(reporter, request, id);
    audit(db, id, 'player', 'submit', now);
    return { id, state: 'new' };
  });
}
export function ownCases(db, actor, offset) {
  return db
    .prepare(
      `SELECT ${publicCols} FROM cases WHERE reporter=? ORDER BY created DESC,id LIMIT 25 OFFSET ?`,
    )
    .all(actor, offset);
}
export function queue(db, staff, state, offset) {
  return db
    .prepare(
      `SELECT ${queueCols},(SELECT count(DISTINCT b.reporter) FROM cases b WHERE b.target=cases.target AND b.match=cases.match AND b.reason=cases.reason) AS related FROM cases WHERE state=? AND (owner IS NULL OR owner=?)
    AND reporter<>? AND target<>? ORDER BY created,id LIMIT 25 OFFSET ?`,
    )
    .all(state, staff.name, staff.game_account, staff.game_account, offset);
}
function allowed(db, staff, id) {
  const row = db
    .prepare('SELECT * FROM cases WHERE id=? AND reporter<>? AND target<>?')
    .get(id, staff.game_account, staff.game_account);
  if (!row) refuse(404, 'E_NOT_FOUND');
  return row;
}
export function details(db, staff, id, now = Date.now()) {
  const row = allowed(db, staff, id);
  if (row.owner !== staff.name) refuse(403, 'E_FORBIDDEN');
  audit(db, id, staff.name, 'read', now);
  return {
    ...db
      .prepare(
        `SELECT ${queueCols},detail,decision,appeal_note,measure,delivered FROM cases WHERE id=?`,
      )
      .get(id),
    evidence: row.evidence ? JSON.parse(row.evidence) : null,
    events: db
      .prepare("SELECT actor,event,at FROM events WHERE case_id=? AND event<>'read' ORDER BY id")
      .all(id),
  };
}
export function transition(
  db,
  staff,
  id,
  version,
  action,
  note,
  measure = 'none',
  now = Date.now(),
) {
  return transaction(db, () => {
    const row = allowed(db, staff, id);
    if (action === 'take-review') {
      if (row.state === 'upheld' && row.owner === staff.name && row.version === version + 1)
        return { ok: true };
      if (row.state !== 'upheld' || row.owner !== null || row.version !== version)
        refuse(409, 'E_REPORT_CONFLICT');
      db.prepare('UPDATE cases SET owner=?,version=version+1 WHERE id=?').run(staff.name, id);
      audit(db, id, staff.name, 'take-review', now);
      return { ok: true };
    }
    if (action !== 'claim' && row.owner !== staff.name) refuse(403, 'E_FORBIDDEN');
    if (action === 'overturn') {
      if (!note || measure !== 'none') refuse(400, 'E_BAD_REQUEST');
      if (row.state === 'dismissed' && row.version === version + 1 && row.appeal_note === note)
        return { ok: true };
      if (row.state !== 'upheld' || row.version !== version) refuse(409, 'E_REPORT_CONFLICT');
      db.prepare(
        "UPDATE cases SET state='dismissed', appeal_note=?, measure=?, delivered=0, version=version+1, updated=? WHERE id=?",
      ).run(note, row.measure === 'none' ? 'none' : 'withdrawn', now, id);
      audit(db, id, staff.name, 'overturn', now);
      return { ok: true };
    }
    const next = action === 'claim' ? 'review' : action === 'release' ? 'new' : action;
    if (
      row.owner === staff.name &&
      row.state === next &&
      row.version === version + 1 &&
      (row.decision ?? '') === note &&
      (row.measure ?? 'none') === measure
    )
      return { ok: true };
    if (
      row.version !== version ||
      (action === 'claim' ? row.state !== 'new' : row.state !== 'review')
    )
      refuse(409, 'E_REPORT_CONFLICT');
    if (
      !['none', 'warning', 'mute1h', 'mute24h'].includes(measure) ||
      (action !== 'upheld' && measure !== 'none')
    )
      refuse(400, 'E_BAD_REQUEST');
    if (measure.startsWith('mute') && (row.reason !== 'abuse' || !row.evidence))
      refuse(400, 'E_REPORT_EVIDENCE');
    if (
      measure !== 'none' &&
      db
        .prepare("SELECT count(*) n FROM events WHERE actor=? AND event='measure' AND at>?")
        .get(staff.name, now - DAY).n >= 10
    )
      refuse(429, 'E_RATE_LIMIT');
    db.prepare(
      'UPDATE cases SET state=?,owner=?,decision=?,measure=?,version=version+1,updated=? WHERE id=?',
    ).run(next, next === 'new' ? null : staff.name, note || null, measure, now, id);
    audit(db, id, staff.name, action, now);
    if (measure !== 'none') audit(db, id, staff.name, 'measure', now);
    return { ok: true };
  });
}
export function pending(db) {
  return db
    .prepare(
      "SELECT id,target,measure,reason,updated AS at FROM cases WHERE (state='upheld' OR measure='withdrawn') AND measure<>'none' AND delivered=0 ORDER BY updated,id LIMIT 25",
    )
    .all();
}
export function acknowledge(db, ids) {
  transaction(db, () => {
    const mark = db.prepare(
      "UPDATE cases SET delivered=1 WHERE id=? AND measure=? AND measure<>'none'",
    );
    for (const { id, measure } of ids) mark.run(id, measure);
  });
}
export function expire(db, now = Date.now()) {
  db.prepare(
    "DELETE FROM cases WHERE created<=? OR (state IN ('upheld','dismissed') AND updated<=?)",
  ).run(now - 90 * DAY, now - 30 * DAY);
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
}
