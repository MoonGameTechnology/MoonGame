import { parseSoloSave, type SoloSave } from './soloSave';
import type { GameState, ScheduledEvent } from '../packages/shared-core/src/state/gameState';
import { spyLineOf, spyLineXp } from '../packages/shared-core/src/state/spyLevel';
import { SOLO_MIGRATIONS, SPY_FOOTHOLD_SOLO_MIGRATION, SPY_LINES_SOLO_MIGRATION } from './soloSaveMigrationPairs';

export * from './soloSaveMigrationPairs';

/** One audited pair of releases: a save written under `fromRules` reads under `toRules`. */
export interface SoloMigration {
  readonly fromRules: string;
  readonly fromData: string;
  readonly fromDataHash: string;
  readonly toRules: string;
  readonly toData: string;
  readonly toDataHash: string;
}

/** Read current saves strictly, or migrate an audited predecessor without
 *  modifying its world, costs, accepted orders, clock, RNG, or saved host policies.
 *  Unknown releases and corrupted envelopes still fail closed. Reading does not
 *  overwrite storage; the ordinary successful save writes the upgraded envelope. */
export function parseCompatibleSoloSave(raw: string | null, rules: string): SoloSave | null {
  const current = parseSoloSave(raw, rules);
  if (current) return current;
  const end = SOLO_MIGRATIONS.findIndex((migration) => migration.toRules === rules);
  for (let start = 0; start <= end; start++) {
    const previous = parseSoloSave(raw, SOLO_MIGRATIONS[start]!.fromRules);
    if (!previous) continue;
    let save: SoloSave | null = previous;
    for (const migration of SOLO_MIGRATIONS.slice(start, end + 1))
      save = save && migrateVersion(save, migration);
    return save;
  }
  return null;
}

/** Older saves carry the chosen flight path and arrival timer. Schedule intel only for
 * intermediate ports still ahead; their owners will be observed when the events run. */
function resumeSpyWaypoints(state: GameState): GameState {
  const extra: ScheduledEvent[] = [];
  let seq = state.scheduleSeq;
  for (const owner of Object.keys(state.spies ?? {}).sort()) {
    for (const spy of state.spies![owner]!) {
      if ((spy.state !== 'travel' && spy.state !== 'return') || spy.mission === undefined) continue;
      for (const point of spy.way?.slice(1, -1) ?? []) {
        if (point.t <= state.time) continue;
        const payload = { owner, spy: owner, spyId: spy.id, mission: spy.mission, world: point.at };
        extra.push({ id: `evt:${seq}`, seq, at: point.t, type: 'espionage.timer.waypoint', payload });
        seq++;
      }
    }
  }
  if (!extra.length) return state;
  return { ...state, scheduleSeq: seq, scheduled: [...state.scheduled, ...extra].sort((a, b) => a.at - b.at || a.seq - b.seq) };
}

/** Assign the old pool before a later order can change which line the saved agent worked in. */
function migrateSpyExperience(state: GameState): GameState {
  if (!state.spies) return state;
  const spies = Object.fromEntries(Object.entries(state.spies).map(([owner, roster]) => [
    owner,
    roster.map(spy => {
      if (spy.xp === undefined || spy.lines) return spy;
      const line = spyLineOf(spy.op) ?? 'recon';
      const points = spyLineXp(spy)[line];
      const { xp: _xp, ...agent } = spy;
      return points > 0 ? { ...agent, lines: { [line]: points } } : agent;
    }),
  ]));
  return { ...state, spies };
}

/** One pair: the save's own pins must name the pair's predecessor, and only they change. */
function migrateVersion(previous: SoloSave, migration: SoloMigration): SoloSave | null {
  const version = previous.state.version;
  // The generated maps use the unpinned prototype version even though
  // their outer save envelope pins the complete catalogue and module graph.
  const generated =
    ['nexus', 'frontier-50', 'frontier-100'].includes(previous.state.mapId ?? '') &&
    version.data === '0.1.0';
  if (
    version.manifest !== '1' ||
    (!generated && version.data !== migration.fromData) ||
    (version.dataHash !== undefined && version.dataHash !== migration.fromDataHash)
  )
    return null;
  let state = previous.state;
  if (migration === SPY_FOOTHOLD_SOLO_MIGRATION) state = resumeSpyWaypoints(state);
  if (migration === SPY_LINES_SOLO_MIGRATION) state = migrateSpyExperience(state);
  return {
    ...previous,
    state: {
      ...state,
      version: { ...version, data: migration.toData, dataHash: migration.toDataHash },
    },
  };
}
