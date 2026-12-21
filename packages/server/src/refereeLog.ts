import type { RefereeEvent } from '@void/protocol';

export function lastDecision(log: readonly RefereeEvent[], matches: (event: RefereeEvent) => boolean) {
  for (let i = log.length - 1; i >= 0; i--) {
    const event = log[i]!;
    if (matches(event)) return event;
  }
  return undefined;
}

export function eligibleReport(log: readonly RefereeEvent[], actor: string, now: number) {
  const prior = log.filter(e => e.action === 'report' && e.actor === actor);
  return log.length < 300 && prior.length < 10 && prior.filter(e => e.wall > now - 600000).length < 3;
}

export function personalRuling(log: readonly RefereeEvent[], seat: string, tenure: number | undefined, now: number) {
  const event = lastDecision(log, e => e.seat === seat && e.tenure === tenure &&
    e.action !== 'report' && e.action !== 'dismiss');
  if (!event) return {};
  const duration = event.action === 'exclude' ? Infinity : event.action === 'mute' ? 3600000 : 30000;
  return now < event.wall + duration ? { ruling: { action: event.action, reason: event.reason } } : {};
}
