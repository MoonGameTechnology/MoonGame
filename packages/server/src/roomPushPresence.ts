import type { GameState, PlayerId } from '@void/shared-core';
import type { MatchRoomOptions, RoomPeer } from './matchRoomTypes';
import { currentSeatAccount, type CareerOwners } from './playerCareer';

export class RoomPushPresence {
  private readonly background = new WeakSet<RoomPeer>();

  constructor(private readonly observe: MatchRoomOptions['observe'], state: GameState, owners: CareerOwners) {
    for (const playerId of Object.keys(owners)) {
      const accountId = currentSeatAccount(state, owners, playerId);
      if (accountId) observe?.({ kind: 'push-owner', playerId, accountId });
    }
  }

  visibility(playerId: PlayerId, peers: Set<RoomPeer> | undefined, peer: RoomPeer, foreground?: boolean): void {
    if (!peers?.has(peer) || foreground === undefined || this.background.has(peer) !== foreground) return;
    if (foreground) this.background.delete(peer);
    else this.background.add(peer);
    this.report(playerId, peers);
  }

  disconnected(playerId: PlayerId, peers: Set<RoomPeer>, peer: RoomPeer): void {
    this.background.delete(peer);
    if (peers.size) this.report(playerId, peers);
  }

  private report(playerId: PlayerId, peers: Set<RoomPeer>): void {
    const foregroundPeers = [...peers].filter(peer => !this.background.has(peer)).length;
    this.observe?.({ kind: 'push-visibility', playerId, foregroundPeers });
  }
}
