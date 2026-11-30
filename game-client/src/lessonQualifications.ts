import {
  GALACTIC_LESSONS,
  readQualifications,
  type GalacticLesson,
} from '../../decisions/galacticLessons';
import { academyComplete } from '../../packages/protocol/src/training';
import { t } from '../../localization/runtime';
import { esc } from './format';
import { readLocal, writeLocal } from './localStore';

const key = (nick: string) => 'vd.qualifications.' + (nick.trim() || 'guest');
export const qualifications = (nick: string) => readQualifications(readLocal(key(nick)));
export function recordLesson(nick: string, lesson: GalacticLesson): boolean {
  const done = qualifications(nick);
  if (!done.includes(lesson)) done.push(lesson);
  writeLocal(key(nick), JSON.stringify(done));
  return academyComplete(id => done.includes(id));
}

/** Restore other-device clears, then submit only missing local qualifications (including legacy saves). */
export async function syncLessonQualifications(
  nick: string,
  progress: Record<string, number>,
  auth: { base: string; token: string },
  current: () => boolean,
): Promise<boolean> {
  for (const id of GALACTIC_LESSONS) {
    if (progress['lesson-' + id] && !qualifications(nick).includes(id)) recordLesson(nick, id);
  }
  let changed = false;
  for (const id of qualifications(nick)) {
    if (!current()) break;
    if (progress['lesson-' + id]) continue;
    const response = await fetch(auth.base + '/profiles/rewards/tutorial/' + id, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + auth.token },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) break;
    changed = true;
  }
  return changed;
}

export const lessonTitle = (id: GalacticLesson) => 'gw.lesson.' + id;

export function lessonBadgesHtml(nick: string): string {
  const badges = qualifications(nick).map(
    (id) => '<span class="pf-medal">✓ ' + esc(t(lessonTitle(id))) + '</span>',
  );
  return badges.length ? '<div class="pf-medals">' + badges.join('') + '</div>' : '';
}
