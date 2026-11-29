// Reproduce the forward deployment described in 2026-11-29-galactic-war-tactics.md.
import { shippedGameData } from '../../data/bundle';
import duel from '../../data/maps/duel-1.json';
import {
  GAME_MODULES, buildStateFromMap, createKernel, parseMatchMap, resolveMatchConfig,
  validateLoadout, type GameState,
} from '../../packages/shared-core/src/index';
import { capitalVictoryStatus } from '../../packages/shared-core/src/state/capitalVictory';
import { setStance } from '../../packages/shared-core/src/state/diplomacy';
import { applyHeroSkillPreset } from '../../packages/shared-core/src/util/heroSkillPreset';

const data = shippedGameData();
const kernel = createKernel(GAME_MODULES);
const map = parseMatchMap(duel);
const mode = resolveMatchConfig(data, { timeScale: 1, modeId: map.mode });
if (!mode.ok) throw new Error(mode.code);
const config = mode.config;
const hour = 3_600_000;

function advance(state: GameState, now: number): GameState {
  const result = kernel.advanceTo(state, { data, config, now });
  if (!result.ok) throw new Error(result.code);
  return result.state;
}

function scenario(hull: string, departure: number | null) {
  let state = buildStateFromMap(map, data, { slots: {
    slot_1: { playerId: 'a', name: 'A', heroes: ['ravager'] },
    slot_2: { playerId: 'b', name: 'B' },
  } });
  setStance(state, 'a', 'b', 'war');
  const player = state.players.a!;
  player.resources = { metal: 600, credits: 600 };
  player.technologies!.completed.push('signal_corps', 'flagship_command');
  const hero = Object.values(state.heroes!).find(h => h.archetype === 'ravager')!;
  hero.grade = 'legendary';
  hero.stars = 1;
  applyHeroSkillPreset(hero, {}, data);

  const modules = hull === 'scout' ? [] : ['radar_module', 'long_range_optics'];
  if (hull === 'picket_frigate') player.technologies!.completed.push('picket_design');
  const fit = validateLoadout(hull, data.units[hull]!, modules, data);
  if (!fit.ok) throw new Error(fit.code);
  // A stationary forward picket is the control. The cheap moving variant reuses the starting scout.
  const markerId = hull === 'scout'
    ? Object.values(state.fleets).find(f => f.owner === 'a' && f.units.some(u => u.unit === 'scout'))!.id
    : 'marker';
  state.fleets[markerId] = {
    id: markerId, owner: 'a', location: departure === null ? 'world_3' : 'north_rim_6', movement: null, traits: [],
    units: [{ unit: hull, count: 1, modules }],
  };
  let sequence = 0;
  function order(type: string, payload: unknown) {
    return kernel.applyAction(state, {
      id: 'research:a:' + ++sequence, playerId: 'a', type, payload, issuedAt: state.time,
    }, { data, config, now: state.time });
  }

  const spawn = order('hero.spawn', { heroId: hero.id, at: markerId });
  if (!spawn.ok) throw new Error(spawn.code);
  state = spawn.state;
  const readyAt = state.heroes![hero.id]!.mobilization!.readyAt;
  let arrivedAt = state.time;
  if (departure !== null) {
    state = advance(state, departure * hour);
    const move = order('fleet.move', { fleetId: markerId, to: 'world_3' });
    if (!move.ok) throw new Error(move.code);
    state = move.state;
    arrivedAt = state.fleets[markerId]!.movement!.arrivesAt;
  }
  state = advance(state, readyAt);
  const cast = order('hero.ability', { heroId: hero.id, abilityId: 'annihilate', target: 'home_2' });

  return {
    hull, departureHours: departure, parkedBeforeSpawnSeconds: Math.round((readyAt - arrivedAt) / 1000),
    deployed: state.heroes![hero.id]!.alive === true,
    result: cast.ok ? cast.state.planets.home_2!.kind : cast.code,
    capitalWinner: cast.ok ? capitalVictoryStatus(cast.state, config.modeId).winner : null,
  };
}

console.table([
  scenario('picket_frigate', null),
  scenario('picket_frigate', 28.75),
  scenario('picket_frigate', 29),
  scenario('scout', 30),
]);
