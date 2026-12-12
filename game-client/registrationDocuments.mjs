import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
export const termsEdition = JSON.parse(read('../packages/protocol/src/registrationTerms.json'));
const documents = [
  ['terms', read('../localization/legal/terms-ru.txt'), 'welcome.terms'],
  ['rules', read('../localization/legal/community-ru.txt'), 'welcome.community-rules'],
];
const digest = createHash('sha256').update(JSON.stringify(documents.map(([, body]) => body))).digest('hex');
if (digest !== termsEdition.sha256) throw Error('E_REGISTRATION_TERMS_REVISION');

export const registrationControls = `<div class="registration-legal">
  <label><input id="cr-accept" type="checkbox" required autocomplete="off"><span data-i18n="welcome.accept-terms"></span></label>
  <label><input id="cr-age" type="checkbox" required autocomplete="off"><span data-i18n="welcome.age-confirm"></span></label>
  <div><a href="#legal-terms" data-i18n="welcome.terms"></a>
  <a id="cr-privacy" hidden data-i18n="welcome.privacy"></a>
  <a href="#legal-rules" data-i18n="welcome.community-rules"></a></div>
  <fieldset id="cr-ad-consent" hidden>
    <legend data-i18n="shop.ads.title"></legend>
    <label><input id="cr-allow-ads" type="checkbox" autocomplete="off"><span data-i18n="shop.ads.agree"></span></label>
    <a href="/ad-consent.txt" target="_blank" rel="noopener" data-i18n="shop.ads.details"></a>
  </fieldset>
</div>`;

const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
// Each shipped UI dictionary has both documents embedded for offline registration.
const languages = readdirSync(new URL('../localization/', import.meta.url))
  .filter(file => /^[a-z]{2}\.ts$/.test(file)).map(file => file.slice(0, -3)).sort();

export const legalDialogs = documents.map(([id, original, key]) => {
  const file = id === 'rules' ? 'community' : 'terms';
  const texts = languages.map(lang => {
    const body = lang === 'ru' ? original : read(`../localization/legal/${file}-${lang}.txt`);
    return `<template lang="${lang}">${escapeText(body)}</template>`;
  }).join('');
  return `<dialog id="legal-${id}" class="legal-document" aria-labelledby="legal-${id}-title"><h2 id="legal-${id}-title" data-i18n="${key}"></h2><div class="legal-body" tabindex="0"></div><button type="button" data-i18n="hud.close"></button>${texts}</dialog>`;
}).join('');

// A native button keeps keyboard activation and never submits the password form.
export const passwordToggle = (id) => `<button id="${id}-visibility" class="cpass-toggle" type="button" aria-controls="${id}" data-i18n-aria="auth.password.show" data-i18n-title="auth.password.show">
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="cpass-slash" d="m3 3 18 18"/></svg>
</button>`;
