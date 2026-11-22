import type { HandlerContext, ModuleSetupApi } from '../../kernel/module';
import type { Spy } from '../../state/gameState';
import { hoursToMs } from '../../action/types';
import { goHome, loseSpy, stepSpy, type SpyStep } from '../../util/spyLife';

function aboard(h: HandlerContext, visit: (owner: string, spy: Spy) => void): void {
  for (const owner of Object.keys(h.state.spies ?? {}).sort()) {
    for (const spy of [...h.state.spies![owner]!]) {
      if (spy.fleetId && (spy.state === 'wait' || spy.state === 'work')) visit(owner, spy);
    }
  }
}

type Arrive = (h: HandlerContext, owner: string, spy: Spy) => void;

/** Boarding starts the original exposure clock. Keep that clock while opening a report. */
export function observeCarrier(h: HandlerContext, owner: string, spy: Spy, hours: number): void {
  spy.state = 'work';
  spy.op = 'recon';
  spy.departedAt = h.ctx.now;
  spy.arrivesAt = h.ctx.now + hoursToMs(h.ctx, hours);
  h.schedule(spy.arrivesAt, 'espionage.timer.fleetReport', {
    owner,
    spy: owner,
    spyId: spy.id,
    mission: spy.mission,
  });
  h.emit('espionage.started', {
    owner,
    spyId: spy.id,
    planetId: spy.location,
    kind: 'recon',
    until: spy.arrivesAt,
  });
}

/** At sea a recall closes observation immediately and the agent leaves at the next port. */
export function recallFromCarrier(h: HandlerContext, owner: string, spy: Spy): boolean {
  const port = h.state.fleets[spy.fleetId!]?.location;
  if (port) {
    spy.location = port;
    return false;
  }
  spy.disembark = true;
  spy.state = 'work';
  delete spy.op;
  delete spy.posted;
  delete spy.arrivesAt;
  h.emit('espionage.cancelled', { owner, spyId: spy.id, planetId: spy.location });
  return true;
}

export function registerSpyCarriers(api: ModuleSetupApi, arrive: Arrive): void {
  function dock(h: HandlerContext, owner: string, spy: Spy, at: string): void {
    spy.location = at;
    if (spy.disembark) goHome(h, owner, spy, arrive);
  }
  api.on('espionage.timer.fleetReport', (e, h) => {
    const step = e.payload as SpyStep;
    const spy = stepSpy(h.state, step);
    if (spy?.state !== 'work' || !spy.fleetId || spy.op !== 'recon' || !h.state.fleets[spy.fleetId])
      return;
    spy.posted = true;
    spy.postedAt = h.ctx.now;
    delete spy.arrivesAt;
  });
  for (const event of ['fleet.arrived', 'fleet.transit']) {
    api.on(event, (e, h) => {
      const p = e.payload as { fleetId: string; at: string };
      aboard(h, (owner, spy) => {
        if (spy.fleetId === p.fleetId) dock(h, owner, spy, p.at);
      });
    });
  }
  api.on('fleet.merged', (e, h) => {
    const p = e.payload as { from: string; into: string };
    aboard(h, (_, spy) => {
      if (spy.fleetId === p.from) spy.fleetId = p.into;
    });
  });
  api.on('fleet.destroyed', (e, h) => {
    const { fleetId } = e.payload as { fleetId: string };
    aboard(h, (owner, spy) => {
      if (spy.fleetId === fleetId) loseSpy(h, owner, spy);
    });
  });
  api.on('time.advanced', (_, h) => {
    aboard(h, (owner, spy) => {
      const fleet = h.state.fleets[spy.fleetId!];
      if (!fleet) loseSpy(h, owner, spy);
      else if (fleet.location) dock(h, owner, spy, fleet.location);
    });
  });
}
