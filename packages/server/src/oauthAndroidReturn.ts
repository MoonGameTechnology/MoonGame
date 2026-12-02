import { createHash } from 'node:crypto';
import type { FastifyReply } from 'fastify';

export function returnToAndroid(reply: FastifyReply, link: string) {
  // Chrome may require a fresh tap before launching another app after an OAuth redirect.
  const launch = "location.replace(document.querySelector('a').href)";
  const hash = createHash('sha256').update(launch).digest('base64');
  return reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer')
    .header('Content-Security-Policy',`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'sha256-${hash}'`)
    .type('text/html').send(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Averion</title><h1>Averion</h1><p><a href="${link.replaceAll('&','&amp;')}">Вернуться в игру / Return to game</a></p><script>${launch}</script></html>`);
}
