export type WheelKind = 'speedup' | 'resources';

export interface WheelTier {
  minutes: number;
  resourceUnits?: number;
  weight: number;
  quantity: number;
}

export interface CardWheelView {
  price: number;
  tiers: WheelTier[];
  resources: string[];
}

export function wheelSpeedId(minutes: number): string {
  return 'card_speed_' + (minutes < 60 ? minutes + 'm' : minutes / 60 + 'h');
}

export function wheelResourceId(resource: string, minutes: number): string {
  return 'card_' + resource + '_' + minutes + 'm';
}
