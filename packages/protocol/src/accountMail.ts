import type { HeroCardId } from '@void/shared-core';

export interface MatchCollectionReward {
  skillCard?: { id: HeroCardId; rank: number };
  pursuitRank?: number;
  hero: string;
  shards: number;
  copies: number;
  scientist?: string;
  scientistShards?: number;
}

export interface AccountMail {
  id: string;
  source: 'compensation' | 'match' | 'season' | 'ava';
  at: number;
  subject?: string;
  sovereigns: number;
  warrants: number;
  moduleId?: string;
  materials?: Record<string, number>;
  collection?: MatchCollectionReward;
  claimedAt?: number;
}
