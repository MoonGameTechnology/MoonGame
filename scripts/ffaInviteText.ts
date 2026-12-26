import { LOCALE_SOURCES } from '../localization/bundles';
import type { invitation } from '../packages/server/src/ffaInvites';

export function renderInvite(candidate: ReturnType<typeof invitation>) {
  const { id, map, speed, template, hook } = candidate;
  const render = (locale: 'ru' | 'en') => {
    const messages = LOCALE_SOURCES[locale];
    const format = messages[template];
    const opening = messages[hook];
    if (!format || !opening) throw Error('E_INVITE_LOCALE');
    return format
      .replace('{hook}', opening)
      .replace('{id}', id)
      .replace('{map}', map.toUpperCase())
      .replace('{speed}', String(speed))
      .replace('{link}', 'https://playaverion.com/game/' + id);
  };
  return { id, text: render('en'), translation: render('ru') };
}
