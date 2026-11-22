import type { HandlerContext, ModuleSetupApi } from '../../kernel/module';
import type { Spy } from '../../state/gameState';
import { noteScouted } from '../../state/spyKnowledge';
import { recruited, stepSpy, type SpyStep } from '../../util/spyLife';

/** Scheduled travel and replacement steps belong to the specific named mission. */
export function registerSpyTravel(
  api: ModuleSetupApi,
  arrive: (h: HandlerContext, owner: string, spy: Spy) => void,
): void {
  api.on('espionage.timer.waypoint', (event, h) => {
    const step = event.payload as SpyStep & { world: string };
    const spy = stepSpy(h.state, step);
    if (
      (spy?.state === 'travel' || spy?.state === 'return') &&
      spy.way?.some((p) => p.at === step.world && p.t === h.ctx.now)
    ) {
      noteScouted(h.state, step.spy, step.world, h.ctx.now);
    }
  });

  api.on('espionage.arrive', (event, h) => {
    const step = event.payload as SpyStep;
    const spy = stepSpy(h.state, step);
    if (!spy || (spy.state !== 'travel' && spy.state !== 'return')) return;
    arrive(h, step.spy, spy);
  });

  api.on('espionage.recruited', (event, h) => {
    const step = event.payload as SpyStep;
    const spy = stepSpy(h.state, step);
    if (spy?.state !== 'recruit') return;
    recruited(h, step.spy, spy);
    h.emit('espionage.recruited', { owner: step.spy, spyId: spy.id });
  });
}
