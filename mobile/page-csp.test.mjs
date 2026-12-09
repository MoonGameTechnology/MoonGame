import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { metaPolicy, withPageCsp } from './page-csp.mjs';

const sha = (body) => `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;
const page = (script) =>
  `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">\n<style>a{}</style><script>${script}</script></head><body></body></html>`;

it('puts one policy right after the charset, hashed over the page', () => {
  const html = withPageCsp(page('go()'));
  const [, policy] =
    /<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(
      html,
    ) ?? [];
  expect(policy).toContain(`script-src ${sha('go()')}`);
  expect(policy).toContain(`style-src ${sha('a{}')}`);
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("connect-src 'self' https: wss:");
  // A meta policy ignores frame-ancestors; the tag leaves it out.
  expect(policy).not.toContain('frame-ancestors');
});

it('re-hashes when a later step edits the page, keeping a single tag', () => {
  const first = withPageCsp(page('go()'));
  const stamped = first.replace('</head>', '<script>window.__BUILD__={}</script></head>');
  const html = withPageCsp(stamped);
  expect(html.match(/http-equiv="Content-Security-Policy"/g)).toHaveLength(1);
  expect(html).toContain(sha('window.__BUILD__={}'));
  expect(withPageCsp(html)).toBe(html);
});

it('fails the build when the page has no charset to anchor the tag', () => {
  expect(() => withPageCsp('<html><head></head></html>')).toThrow(/page-csp/);
});

it('never lets a quote into the attribute', () => {
  expect(metaPolicy(page('x="1"'))).not.toContain('"');
});
