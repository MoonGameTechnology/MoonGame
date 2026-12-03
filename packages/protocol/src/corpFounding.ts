export const CORP_FOUNDER_LEVEL = 10;

/** Present only for an account with active premium. */
export interface CorpFoundingView {
  level: number;
  hasFounder: boolean;
}

export function canFoundCorp(view: CorpFoundingView | null): boolean {
  return view !== null && view.level >= CORP_FOUNDER_LEVEL && view.hasFounder;
}

export function parseCorpFounding(raw: unknown): CorpFoundingView | null {
  if (!raw || typeof raw !== 'object' || !('level' in raw) || !('hasFounder' in raw)) return null;
  if (typeof raw.level !== 'number' || !Number.isSafeInteger(raw.level) || raw.level < 1 ||
      typeof raw.hasFounder !== 'boolean') return null;
  return { level: raw.level, hasFounder: raw.hasFounder };
}
