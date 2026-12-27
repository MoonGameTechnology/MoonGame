import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AccountMail, MetaEconomyAccount } from '@void/protocol';
import type { MetaEconomyStore } from './metaEconomyStore';
import type { MatchApiDeps } from './matchApi';
import { metaEconomyFingerprint } from './metaEconomyIdentity';

const amount = z.number().int().min(0).max(1_000_000);
export const compensationSchema = z
  .object({
    requestId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    login: z.string().min(1).max(80),
    subject: z.string().trim().min(1).max(200),
    sovereigns: amount.default(0),
    warrants: amount.default(0),
  })
  .strict()
  .refine((value) => value.sovereigns + value.warrants > 0);

export function deliverMail(account: MetaEconomyAccount, letter: AccountMail): void {
  // Retain every outstanding attachment and the latest 100 settled letters.
  const mailbox = account.mailbox ?? [];
  if (mailbox.some((item) => item.id === letter.id)) return;
  const sorted = [letter, ...mailbox].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  let settled = 0;
  account.mailbox = sorted.filter((item) => item.claimedAt === undefined || ++settled <= 100);
}

export async function sendCompensation(
  store: MetaEconomyStore,
  recipient: string,
  sender: string,
  draft: z.infer<typeof compensationSchema>,
  at: number,
) {
  const id = metaEconomyFingerprint(['mail', sender, recipient, draft.requestId]);
  const fingerprint = metaEconomyFingerprint(draft);
  return store.transaction([recipient], async (tx) => {
    const key = 'mail:' + id;
    const existing = await tx.receipt(key);
    if (existing) return existing.fingerprint === fingerprint;
    deliverMail(tx.account(recipient), {
      id,
      source: 'compensation',
      subject: draft.subject,
      at,
      sovereigns: draft.sovereigns,
      warrants: draft.warrants,
    });
    await tx.saveReceipt(key, fingerprint, { id });
    return true;
  });
}

export function registerMailbox(
  app: FastifyInstance,
  store: MetaEconomyStore,
  identify: NonNullable<MatchApiDeps['identify']>,
) {
  app.get('/mailbox', async (req, reply) => {
    const who = await identify(req);
    reply.header('cache-control', 'no-store');
    return who
      ? { letters: (await store.read(who.accountId)).mailbox ?? [] }
      : reply.code(401).send({ error: 'E_AUTH' });
  });
  app.post<{ Params: { id: string } }>('/mailbox/:id/claim', async (req, reply) => {
    const who = await identify(req);
    if (!who) return reply.code(401).send({ error: 'E_AUTH' });
    const result = await store.transaction([who.accountId], async (tx) => {
      const account = tx.account(who.accountId);
      const letter = account.mailbox?.find((item) => item.id === req.params.id);
      if (!letter) return null;
      if (letter.claimedAt === undefined) {
        const balance = (account.sovereigns ?? 0) + letter.sovereigns;
        if (!Number.isSafeInteger(balance)) throw Error('E_META_LIMIT');
        const at = Date.now();
        if (letter.warrants)
          await tx.creditWarrants(who.accountId, letter.warrants, 'mail', letter.id, at);
        const claim = 'mail-claim:' + metaEconomyFingerprint([who.accountId,letter.id]);
        if (await tx.receipt(claim)) throw Error('E_MAIL_RECEIPT');
        await tx.saveReceipt(claim, metaEconomyFingerprint([letter.sovereigns,letter.warrants]), { ok: true, id: letter.id, sovereigns: letter.sovereigns, warrants: letter.warrants });
        account.sovereigns = balance;
        letter.claimedAt = at;
      }
      return { letter, balance: account.sovereigns ?? 0 };
    });
    return result ?? reply.code(404).send({ error: 'E_NO_MAIL' });
  });
}
