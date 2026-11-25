import { validHeroPreset, type HeroSkillPresets } from '../../packages/shared-core/src/util/heroSkillPreset';
import { data } from './gameData';
import { readLocal, writeLocal } from './localStore';
import type { MetaSession } from './metaEconomyClient';

export function heroPresetKey(base: string | undefined, nick: string): string {
  return 'vd.hero-skills.' + JSON.stringify([base ?? 'local', nick.trim().toLowerCase()]);
}

function parse(value: unknown): HeroSkillPresets {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, slots]) => validHeroPreset(id, slots, data)));
}

export function readHeroPresets(key: string): HeroSkillPresets {
  try { return parse(JSON.parse(readLocal(key) ?? '{}')); } catch { return {}; }
}

export function createHeroPresetClient(key: () => string, session: () => Promise<MetaSession | null>, paint: () => void) {
  let generation = 0;
  let busy = false;
  let saving = false;
  let failed = false;
  let values: HeroSkillPresets = {};
  const update = async (change?: { hero: string; slots: (string | null)[] }) => {
    if (saving || (change && busy)) return;
    saving = !!change;
    const revision = ++generation;
    const owner = key();
    const current = () => revision === generation && owner === key();
    busy = true;
    failed = false;
    paint();
    try {
      const auth = await session();
      if (!current()) return;
      let next = readHeroPresets(owner);
      if (auth) {
        const path = '/arsenal/hero-skills' + (change ? '/' + encodeURIComponent(change.hero) : '');
        const response = await fetch(auth.base + path, {
          method: change ? 'POST' : 'GET',
          headers: { authorization: 'Bearer ' + auth.token, ...(change ? { 'content-type': 'application/json' } : {}) },
          ...(change ? { body: JSON.stringify(change.slots) } : {}),
        });
        if (!response.ok) throw new Error('E_NETWORK');
        if (!change) next = parse(await response.json());
      }
      if (!current()) return;
      if (change) next[change.hero] = [...change.slots];
      values = next;
      writeLocal(owner, JSON.stringify(values));
    } catch {
      if (current()) failed = true;
    } finally {
      if (current()) { busy = false; saving = false; paint(); }
    }
  };
  return {
    update,
    state: () => ({ presets: values, presetBusy: busy, presetFailed: failed }),
    forget: () => { generation++; saving = false; busy = false; failed = false; values = {}; },
  };
}
