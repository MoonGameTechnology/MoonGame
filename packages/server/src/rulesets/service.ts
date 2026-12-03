import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GameState } from '@void/shared-core';
import type { MatchSnapshot, MatchStore } from '../store/types';
import { MatchRulesMismatch } from '../matchRules';
import { RulesetRegistry } from './registry';
import { RulesetSigner } from './signing';
import { FileRulesetStore, readImageRuleset } from './files';
import { loadRulesetKey } from './keyFile';
import { assertSnapshotPin } from './snapshot';
import { RulesetError, type RulesetRuntime } from './types';

export class MatchRulesets {
  constructor(readonly registry: RulesetRegistry, readonly current: RulesetRuntime) {}

  /** New worlds alone use the current default. Loading never adopts new rules. */
  newSnapshot(snapshot: MatchSnapshot): MatchSnapshot {
    if (snapshot.ruleset || snapshot.state.version.data !== this.current.descriptor.data.version ||
        snapshot.state.version.dataHash !== this.current.descriptor.data.hash)
      throw new RulesetError('E_RULESET_PIN_CONFLICT');
    const ruleset = this.registry.bind(snapshot.matchId, this.current, this.current.configFor(snapshot.state));
    return { ...snapshot, ruleset, dataVersion: ruleset.version.data,
      state: { ...snapshot.state, version: { ...ruleset.version } } };
  }

  async resolve(snapshot: MatchSnapshot): Promise<RulesetRuntime> {
    try {
      if (!snapshot.ruleset) throw new RulesetError('E_RULESET_MISSING');
      assertSnapshotPin(snapshot, snapshot.ruleset);
      return await this.registry.resolve(snapshot.matchId, snapshot.ruleset);
    } catch (error) {
      if (!(error instanceof RulesetError)) throw error;
      // Existing isolation/reporting path: no room, receipts, timers or replacement world.
      throw new MatchRulesMismatch(snapshot.matchId, 'ruleset', error.code);
    }
  }

  /** Decorate NEW snapshot creation (ordinary / AvA / admin) at the shared store seam. */
  pinNewMatches(store: MatchStore): MatchStore {
    const prepare = (snapshot: MatchSnapshot): MatchSnapshot => this.newSnapshot(snapshot);
    return new Proxy(store, { get(target, property) {
      if (property === 'save') return async (snapshot: MatchSnapshot, mode?: 'if-absent') => {
        const existing = await target.load(snapshot.matchId);
        if (existing && mode === 'if-absent') return;
        if (!existing && !snapshot.ruleset) snapshot = prepare(snapshot);
        await target.save(snapshot, mode);
      };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
}

export async function createMatchRulesets(store: MatchStore, env = process.env, base = import.meta.url): Promise<MatchRulesets> {
  const production = env.PROD === '1' || env.PROD === 'true' || env.NODE_ENV === 'production';
  const persistent = !!env.DATABASE_URL;
  if (persistent && !store.hasPinnedMatches) throw new RulesetError('E_RULESET_KEY');
  const hasPins = persistent ? await store.hasPinnedMatches!() : false;
  const keyPath = env.RULESET_KEY_FILE || (persistent ? join(homedir(), '.local/share/void/ruleset-key') : undefined);
  if (production && !env.RULESET_KEY_FILE) throw new RulesetError('E_RULESET_KEY');
  const signer = new RulesetSigner(keyPath ? await loadRulesetKey(keyPath, !hasPins && env.RULESET_KEY_REQUIRED !== '1') : randomBytes(32));
  const embedded = await readImageRuleset(fileURLToPath(new URL('./current-ruleset.mjs', base)),
    fileURLToPath(new URL('./current-ruleset.json', base)), signer);
  const files = new FileRulesetStore(env.RULESET_CACHE_DIR || '/app/rulesets', signer, embedded, production);
  const registry = new RulesetRegistry(files, signer);
  const current = await registry.get(embedded.descriptor.id);
  return new MatchRulesets(registry, current);
}

// These signed revisions already applied card.payload.units before the capsule advertised
// fixedResourceCards. Preserve the budget in matches pinned to those immutable builds.
const fixedCardRevisions = new Set([
  'b46e1eaa1b254563981b70df2e2b9ff34070a22a',
  'ba64e46eec2b4f2bc8b42bfc54e9f60c3406065c',
  '214f38dca7e65f27f88a2b97cb61efbfbb176035',
  '7829fe2a3a383c5611c6a961ccf8c6270cda8f0e',
]);

/** Public data only. The HMAC, legacy evidence and server filesystem never go on wire. */
export function publicRules(runtime: RulesetRuntime, state: Pick<GameState, 'version'>, config: import('@void/shared-core').MatchConfig): import('@void/protocol').MatchRulesCatalog {
  const advertised = runtime.descriptor.view;
  const view = advertised?.fixedResourceCards === undefined && fixedCardRevisions.has(runtime.descriptor.source)
    ? { ...advertised, fixedResourceCards: true } : advertised;
  return { id: runtime.descriptor.id, version: state.version, data: runtime.data,
    config, actions: runtime.descriptor.actions, ...(view ? { view } : {}) };
}
