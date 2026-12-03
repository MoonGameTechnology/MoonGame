export interface AccountMail {
  id: string;
  source: 'compensation' | 'match' | 'season' | 'ava';
  at: number;
  subject?: string;
  sovereigns: number;
  warrants: number;
  moduleId?: string;
  materials?: Record<string, number>;
  collection?: {
    pursuitRank?: number;
    hero: string;
    shards: number;
    copies: number;
    scientist?: string;
    scientistShards?: number;
  };
  claimedAt?: number;
}
