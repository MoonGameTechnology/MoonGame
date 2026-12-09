import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  qualifications,
  recordLesson,
  startLessonTicket,
  syncLessonQualifications,
} from './lessonQualifications';

const values = new Map<string, string>();
const auth = { base: 'https://averion.test', token: 'tok' };
beforeEach(() => {
  values.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('a lesson is claimed with the ticket of its start; a lesson without one is not sent', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ticket: 'T-nav' }));
  vi.stubGlobal('fetch', fetch);
  await startLessonTicket('Vega', 'navigation', async () => auth);
  expect(fetch.mock.calls[0]![0]).toBe('https://averion.test/profiles/rewards/tutorial/navigation/start');
  recordLesson('Vega', 'navigation');
  recordLesson('Vega', 'mining'); // offline: no ticket
  fetch.mockResolvedValueOnce(Response.json({ lesson: 'navigation' }));
  expect(await syncLessonQualifications('Vega', {}, auth, () => true)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  const [url, init] = fetch.mock.calls[1]! as [string, RequestInit];
  expect(url).toBe('https://averion.test/profiles/rewards/tutorial/navigation');
  expect(JSON.parse(init.body as string)).toEqual({ ticket: 'T-nav' });
  // Paid: the ticket is dropped and nothing is resent.
  expect(await syncLessonQualifications('Vega', { 'lesson-navigation': 1 }, auth, () => true)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(qualifications('Vega')).toEqual(['navigation', 'mining']);
});

it('too soon keeps the ticket for the next sync; a refused ticket is dropped, and the rest still go', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const id of ['navigation', 'mining', 'science'] as const) {
    fetch.mockResolvedValueOnce(Response.json({ ticket: 'T-' + id }));
    await startLessonTicket('Vega', id, async () => auth);
    recordLesson('Vega', id);
  }
  fetch
    .mockResolvedValueOnce(Response.json({ error: 'E_LESSON_TOO_SOON' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ error: 'E_LESSON_TICKET' }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ lesson: 'science' }));
  expect(await syncLessonQualifications('Vega', {}, auth, () => true)).toBe(true);
  fetch.mockResolvedValueOnce(Response.json({ lesson: 'navigation' }));
  await syncLessonQualifications('Vega', { 'lesson-science': 1 }, auth, () => true);
  const claimed = fetch.mock.calls.slice(3).map((c) => String(c[0]).split('/').pop());
  expect(claimed).toEqual(['navigation', 'mining', 'science', 'navigation']);
});

it('a guest or a failed start leaves no ticket; a recorded lesson keeps its first ticket', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ ticket: 'T-new' }));
  vi.stubGlobal('fetch', fetch);
  await startLessonTicket('Vega', 'navigation', async () => null);
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({ ticket: 'T-old' }));
  await startLessonTicket('Vega', 'navigation', async () => auth);
  recordLesson('Vega', 'navigation');
  await startLessonTicket('Vega', 'navigation', async () => auth);
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(Response.json({ lesson: 'navigation' }));
  await syncLessonQualifications('Vega', {}, auth, () => true);
  expect(JSON.parse((fetch.mock.calls[1]![1] as RequestInit).body as string)).toEqual({ ticket: 'T-old' });
});
