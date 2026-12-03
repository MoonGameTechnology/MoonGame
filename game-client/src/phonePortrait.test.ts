import { expect, it, vi } from 'vitest';
import { preferPhonePortrait } from './phonePortrait';

function browser(width = 390, height = 844, coarse = true) {
  const doc = Object.assign(new EventTarget(), { hidden: false, fullscreenElement: null as object | null });
  const lock = vi.fn<(type: 'portrait') => Promise<void>>().mockResolvedValue(undefined);
  const win = { document: doc, screen: { width, height, orientation: { lock } },
    matchMedia: () => ({ matches: coarse }) } as unknown as Window;
  return { win, doc, lock };
}

it('silently accepts a tab refusing the lock and retries when the phone enters fullscreen', async () => {
  const { win, doc, lock } = browser(844, 390);
  lock.mockRejectedValueOnce(new DOMException('Denied', 'SecurityError'));
  preferPhonePortrait(win);
  await Promise.resolve();
  doc.dispatchEvent(new Event('fullscreenchange'));
  expect(lock.mock.calls).toEqual([['portrait']]);
  doc.fullscreenElement = {};
  doc.dispatchEvent(new Event('fullscreenchange'));
  expect(lock.mock.calls).toEqual([['portrait'], ['portrait']]);
});

it('requests portrait when an initially hidden phone tab becomes visible', () => {
  const { win, doc, lock } = browser();
  doc.hidden = true;
  preferPhonePortrait(win);
  expect(lock).not.toHaveBeenCalled();
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(lock).toHaveBeenCalledWith('portrait');
});

it('leaves tablets, mouse-driven windows and browsers without the lock API usable', () => {
  for (const { win, lock } of [browser(1024, 768), browser(844, 390, false)]) {
    preferPhonePortrait(win);
    expect(lock).not.toHaveBeenCalled();
  }
  expect(() => preferPhonePortrait({ screen: {} } as Window)).not.toThrow();
});
