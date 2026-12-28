import { afterEach, expect, it, vi } from 'vitest';
import { waitForApp } from './harnessKit.mjs';

afterEach(() => vi.unstubAllGlobals());

function pageWithPhases(phases) {
  return {
    async waitForFunction(test) {
      for (const phase of phases) {
        vi.stubGlobal('document', {
          body: { classList: { contains: name => phase === name } },
          getElementById: () => ({ textContent: 'E_CLIENT_MODULE' }),
        });
        const result = test();
        if (result) return { jsonValue: () => result };
      }
      throw new Error('timeout');
    },
  };
}

it('waits through the static HTML and delayed bootstrap until handlers are ready', async () => {
  const page = pageWithPhases(['app-booting', '', 'app-starting', 'app-ready']);
  await waitForApp(page);
  expect(globalThis.document.body.classList.contains('app-ready')).toBe(true);
});

it('reports a failed bootstrap without waiting for readiness', async () => {
  const page = pageWithPhases(['app-booting', 'app-startup-failed']);
  await expect(waitForApp(page)).rejects.toThrow('E_CLIENT_MODULE');
});
