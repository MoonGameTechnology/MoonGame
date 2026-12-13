import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScientistClient, scientistProgress } from './scientistStock';

const stock = { shards: { overseer: 100 }, thresholds: { overseer: 100, polymath: 400 } };
const auth = async () => ({ base: '/api', token: 'test' });

afterEach(() => vi.unstubAllGlobals());

describe('совет учёных аккаунта', () => {
  it('отличает отсутствие осколков от неизвестной цены и открывает ровно на пороге', () => {
    expect(scientistProgress(stock, 'polymath')).toEqual({ cost: 400, have: 0, unlocked: false });
    expect(scientistProgress(stock, 'overseer')?.unlocked).toBe(true);
    expect(scientistProgress(stock, 'unknown')).toBeUndefined();
  });

  it('игнорирует ответ после выхода и не запрашивает осколки гостю', async () => {
    const paint = vi.fn();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const fetcher = vi.fn(() => pending);
    vi.stubGlobal('fetch', fetcher);
    let account = 'first';
    const client = createScientistClient(() => account, () => account ? auth() : Promise.resolve(null), paint);
    const old = client.refresh();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    client.forget();
    account = '';
    await client.refresh();
    finish(Response.json(stock));
    await old;
    expect(client.state()).toBe('guest');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(paint).toHaveBeenCalledOnce();
  });

  it('при ошибке или неверных данных допускает повторную загрузку и не показывает чужую коллекцию', async () => {
    let account = 'first';
    const client = createScientistClient(() => account, auth, vi.fn());
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...stock, thresholds: { overseer: 0 } }))
      .mockResolvedValueOnce(Response.json(stock)));
    await client.refresh();
    expect(client.state()).toBe('failed');
    await client.refresh();
    expect(client.state()).toBe('failed');
    await client.refresh();
    expect(client.state()).toEqual(stock);
    account = 'second';
    expect(client.state()).toBe('loading');
  });
});
