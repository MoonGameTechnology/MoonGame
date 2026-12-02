import { hasKey, t } from '../../localization/runtime';
import { cardTime } from './inventoryCard';

export function stockCardName(id: string, hours: number, resource?: string): string {
  const key = 'meta.card.' + id.slice(5);
  if (hasKey(key)) return t(key);
  if (resource) return t('hud.resource.' + resource);
  return t('arsenal.card.speedup') + ' · ' + cardTime(hours);
}
