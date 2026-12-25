// Presets serialized in shipLoadouts at match start. Production uses loadoutEditor
// and the shared module catalog for validation and stat previews.
export interface ShipLoadout {
  hull: string;
  modules: (string | null)[];
}

export const DEFAULT_SHIP_LOADOUTS: ShipLoadout[] = [
  { hull: 'cruiser', modules: ['battery', 'plating', 'shield'] },
  { hull: 'scout_drone', modules: ['thruster'] },
  { hull: 'carrier', modules: ['plating', 'plating'] },
];
