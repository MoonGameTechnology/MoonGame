import { expect, it, vi } from 'vitest';
import { initSound } from './sound';

function player() {
  const page = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: page });
  const audio = {
    querySelectorAll: () => [], ownerDocument: doc, paused: true, currentTime: 0, volume: 1,
    play: vi.fn(async () => { audio.paused = false; }),
    pause: vi.fn(() => { audio.paused = true; }),
  };
  const sound = initSound(null, audio as unknown as HTMLAudioElement);
  return { sound, audio, doc, page };
}

it('streams only in the hub and keeps the playback position across screens and pauses', () => {
  const { sound, audio, doc, page } = player();
  doc.dispatchEvent(new Event('click'));
  expect(audio.play).not.toHaveBeenCalled();
  sound.showHubMusic!(true);
  sound.showHubMusic!(true);
  expect(audio.play).toHaveBeenCalledTimes(1);
  audio.currentTime = 42;
  sound.setMusicVolume(0.5);
  expect(audio.volume).toBeCloseTo(0.2);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  sound.setPaused(true);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(audio.paused).toBe(true);
  sound.setPaused(false);
  expect(audio.paused).toBe(false);
  page.dispatchEvent(new Event('pagehide'));
  sound.setEnabled(false);
  page.dispatchEvent(new Event('pageshow'));
  expect(audio.paused).toBe(true);
  sound.setEnabled(true);
  sound.showHubMusic!(false);
  sound.setMusicVolume(1);
  doc.dispatchEvent(new Event('click'));
  expect(audio.paused).toBe(true);
  expect(audio.currentTime).toBe(42);
});

it('retries blocked autoplay on a gesture and honours a zero volume', async () => {
  const { sound, audio, doc } = player();
  audio.play.mockRejectedValueOnce(new Error('NotAllowedError'));
  sound.showHubMusic!(true);
  await Promise.resolve();
  doc.dispatchEvent(new Event('click'));
  expect(audio.paused).toBe(false);
  sound.setMusicVolume(0);
  expect(audio.paused).toBe(true);
  doc.dispatchEvent(new Event('keydown'));
  expect(audio.play).toHaveBeenCalledTimes(2);
});

it('mixes the hole loop by camera focus and effects volume independently of music', () => {
  const menu = player().audio;
  const hole = player().audio;
  const sound = initSound(null, menu as unknown as HTMLAudioElement, hole as unknown as HTMLAudioElement);
  sound.showHubMusic!(true);
  sound.setMusicVolume(0.5);
  sound.setVolume(0.8);
  sound.setBlackHoleFocus(0.5);
  expect(hole.volume).toBeCloseTo(0.16);
  sound.setBlackHoleFocus(1);
  expect(hole.play).toHaveBeenCalledTimes(1);
  expect(hole.volume).toBeCloseTo(0.32);
  sound.setMusicVolume(0);
  expect(menu.paused).toBe(true);
  expect(hole.paused).toBe(false);
  sound.setVolume(0);
  expect(hole.paused).toBe(true);
  sound.setVolume(1);
  expect(hole.paused).toBe(false);
  sound.setPaused(true);
  expect(hole.paused).toBe(true);
  sound.setPaused(false);
  expect(hole.paused).toBe(false);
  sound.setBlackHoleFocus(0);
  expect(hole.paused).toBe(true);
});

it('mixes nearby stars on the effects channel and pauses them when focus is lost', () => {
  const star = Object.assign(player().audio, { dataset: { star: 'red_giant' } });
  const sound = initSound(null, null, null, [star as unknown as HTMLAudioElement]);
  sound.setMusicVolume(0);
  sound.setVolume(0.5);
  sound.setStarFocus('red_giant', 0.75);
  expect(star.volume).toBeCloseTo(0.15);
  sound.setVolume(0);
  expect(star.paused).toBe(true);
  sound.setVolume(1);
  expect(star.paused).toBe(false);
  sound.setStarFocus('red_giant', 0);
  expect(star.paused).toBe(true);
});

it('cycles through all hub tracks and remembers the opener across launches', () => {
  const values = new Map<string, string>();
  const store = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v) };
  const tracks = ['march', 'grandeur', 'resolve'];
  function launch() {
    const audio = Object.assign(new EventTarget(), player().audio, {
      src: '', ended: true, querySelectorAll: () => tracks.map(src => ({ src })),
    });
    const music = initSound(store, audio as unknown as HTMLAudioElement);
    music.showHubMusic!(true);
    return { audio, music };
  }
  const { audio, music } = launch();
  const first = audio.src;
  music.showHubMusic!(true);
  expect(audio.src).toBe(first);
  for (let i = 1; i <= 3; i++) {
    audio.dispatchEvent(new Event('ended'));
    expect(audio.src).toBe(tracks[(tracks.indexOf(first) + i) % tracks.length]);
  }
  music.showHubMusic!(false);
  music.showHubMusic!(true);
  expect(audio.src).not.toBe(first);
  expect(launch().audio.src).not.toBe(audio.src);
});
