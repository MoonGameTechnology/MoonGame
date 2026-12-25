import { readBool, readNum, type PrefStore } from './prefs';

// The splash runs before the mixer and its recordings have loaded.
export const STORE_ON = 'void.snd';
export const EFFECTS_VOL = 'void.sfxVol';
export const MUSIC_VOL = 'void.musicVol';
export const MASTER_TRIM = 0.4;

export function readSoundPrefs(store: PrefStore | null) {
  const previousVolume = readNum('void.sndVol', 0.7, 0, 1, store);
  return {
    on: readBool(STORE_ON, true, store),
    musicOn: readBool('void.musicOn', true, store),
    effectsOn: readBool('void.effectsOn', true, store),
    vol: readNum(EFFECTS_VOL, previousVolume, 0, 1, store),
    musicVol: readNum(MUSIC_VOL, previousVolume, 0, 1, store),
  };
}
