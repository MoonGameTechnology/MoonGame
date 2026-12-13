import { z } from 'zod';
import type { CorpArsenalRecipe } from '@void/protocol';
import rawRecipes from '../../../data/corpArsenalRecipes.json';
import modules from '../../../data/corporateModules.json';
import economy from '../../../data/metaEconomy.json';
import { CORP_BUILDINGS } from './corpConstruction';
import { metaEconomyFingerprint } from './metaEconomyIdentity';

const warehouseLevels = CORP_BUILDINGS.find((b) => b.id === 'warehouse')?.levels.length ?? 0;
const corporateMaterials = new Set(
  Object.entries(economy.materials)
    .filter(([, m]) => 'purpose' in m && m.purpose === 'corporation')
    .map(([id]) => id),
);
const recipe = z
  .object({
    defId: z.string().refine((id) => Object.hasOwn(modules, id)),
    warehouseLevel: z.number().int().min(1).max(warehouseLevels),
    materials: z
      .record(
        z.string().refine((id) => corporateMaterials.has(id)),
        z.number().int().positive().safe(),
      )
      .refine((cost) => Object.keys(cost).length > 0),
  })
  .strict();
const recipes = z
  .array(recipe)
  .nonempty()
  .refine((rows) => new Set(rows.map((r) => r.defId)).size === rows.length);

/** Fail at startup if a recipe cannot be built or its price contains a personal resource. */
export const corpArsenalRecipes: readonly CorpArsenalRecipe[] = recipes
  .parse(rawRecipes)
  .map((row) => ({
    ...row,
    quote: metaEconomyFingerprint({ ...row, battles: 3 }),
    extended: ([5, 7] as const).map((battles) => {
      const materials = {
        ...row.materials,
        construction_blocks: row.materials.construction_blocks! + 2 * (battles - 3),
        engineering_kits: row.materials.engineering_kits! + battles - 3,
      };
      return { battles, materials, quote: metaEconomyFingerprint({ ...row, materials, battles }) };
    }),
  }));
