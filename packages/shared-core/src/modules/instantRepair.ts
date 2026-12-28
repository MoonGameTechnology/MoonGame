/** Account-funded repair is issued only by the host. Player orders cannot repair hulls. */
import type { GameModule } from '../kernel/module';
import { missingHull } from '../util/repair';
import { ownFleet } from '../util/combat';
import { rejectMine } from '../util/fleet';
import { fortressSiteOf } from '../state/fortress';

export const instantRepairModule: GameModule = {
  id: 'instant-repair',
  version: '2.0.0',
  setup(api) {
    // The host handles payment outside the match. Keep this out of actionPayloadSchemas.
    api.onAction('fleet.premiumRepair', (action, h) => {
      const p = action.payload as { fleetId?: unknown };
      if (typeof p?.fleetId !== 'string') return h.reject('E_BAD_PAYLOAD');
      const f = ownFleet(h.state, p.fleetId);
      if (!f || f.owner !== action.playerId) return h.reject('E_NO_FLEET');
      if (fortressSiteOf(h.state, f.id)) return h.reject('E_USE_STATION_REPAIR');
      rejectMine(h, f);
      if (f.battleId) return h.reject('E_IN_BATTLE');
      const hull = missingHull(f, h.ctx.data);
      if (hull <= 0) return h.reject('E_NOTHING_TO_REPAIR');
      for (const stack of [...f.units, ...(f.landing ?? [])]) delete stack.hp;
      h.emit('fleet.instantRepaired', { fleetId: f.id, owner: f.owner, credits: 0, hull });
    });
  },
};
