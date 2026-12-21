export interface PressPoint {
  x: number;
  y: number;
}
export interface PressMap {
  mapId: string;
  nodes: Array<PressPoint & { id: string; kind: string }>;
  lanes: PressPoint[][];
}
export type RefereeAction = 'pause' | 'resume' | 'warn' | 'mute' | 'exclude' | 'restore' | 'dismiss' | 'report';
export interface RefereeEvent {
  action: RefereeAction;
  actor: string;
  reason: string;
  wall: number;
  game: number;
  seat?: string;
  nick?: string;
  tenure?: number;
  request?: string;
  incident?: number;
}
export interface PressFrame {
  referee?: RefereeEvent[];
  pauseReason?: string;
  preparationRemainingMs?: number;
  time: number;
  startedAt: number;
  status: 'ongoing' | 'ended';
  running: boolean;
  winner: string | null;
  players: Array<{ id: string; name?: string; score: number }>;
  owners: Record<string, string | null>;
  fleets: Array<PressPoint & { id: string; owner: string; units: number }>;
  battles: Array<{ location: string; phase: 'orbital' | 'ground'; round: number }>;
  map?: PressMap;
}
