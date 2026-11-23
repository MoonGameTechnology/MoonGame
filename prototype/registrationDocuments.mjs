import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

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
  <div><a href="#legal-terms" data-i18n="welcome.terms"></a>
  <a id="cr-privacy" hidden data-i18n="welcome.privacy"></a>
  <a href="#legal-rules" data-i18n="welcome.community-rules"></a></div>
</div>`;

const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const legalDialogs = documents.map(([id, body, key]) =>
  `<dialog id="legal-${id}" class="legal-document" aria-labelledby="legal-${id}-title"><h2 id="legal-${id}-title" data-i18n="${key}"></h2><div lang="ru" class="legal-body" tabindex="0">${escapeText(body)}</div><button type="button" data-i18n="hud.close"></button></dialog>`
).join('');
