import {
  GALACTIC_LESSONS,
  readQualifications,
  type GalacticLesson,
} from '../../decisions/galacticLessons';
import { t } from '../../localization/runtime';
import { esc } from './format';
import { readLocal, writeLocal } from './localStore';

const key = (nick: string) => 'vd.qualifications.' + (nick.trim() || 'guest');
export const qualifications = (nick: string) => readQualifications(readLocal(key(nick)));
export function recordLesson(nick: string, lesson: GalacticLesson): boolean {
  const done = qualifications(nick);
  if (!done.includes(lesson)) done.push(lesson);
  writeLocal(key(nick), JSON.stringify(done));
  return done.length === GALACTIC_LESSONS.length;
}

export const lessonTitle = {
  outpost: 'gw.outpost',
  research: 'gw.research',
  repair: 'gw.repair',
  air: 'gw.air',
  landing: 'gw.landing',
} as const;

export function lessonBadgesHtml(nick: string): string {
  const badges = qualifications(nick).map(
    (id) => '<span class="pf-medal">✓ ' + esc(t(lessonTitle[id])) + '</span>',
  );
  return badges.length ? '<div class="pf-medals">' + badges.join('') + '</div>' : '';
}
