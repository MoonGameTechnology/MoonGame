import { detach } from './detach';
import { LOCALE, t } from '../../localization/runtime';
import { esc } from './format';
import { CHAT_LANGUAGES, translationMobileData, translationTarget } from './chatTranslationPrefs';

interface Cap {
  getPlatform?(): string;
  nativePromise?(
    plugin: string,
    method: string,
    args: Record<string, unknown>,
  ): Promise<{ language?: string; text?: string }>;
  isPluginAvailable?(plugin: string): boolean;
}
interface BuiltinTranslator {
  translate(text: string): Promise<string>;
  destroy(): void;
}
interface Detector {
  detect(text: string): Promise<{ detectedLanguage: string; confidence: number }[]>;
  destroy(): void;
}
type AiHost = typeof globalThis & {
  Capacitor?: Cap;
  Translator?: {
    create(pair: { sourceLanguage: string; targetLanguage: string }): Promise<BuiltinTranslator>;
  };
  LanguageDetector?: { create(): Promise<Detector> };
};
const host = globalThis as AiHost;
function native() {
  const c = host.Capacitor;
  return c?.getPlatform?.() === 'android' && c.isPluginAvailable?.('ChatTranslation')
    ? c
    : undefined;
}
export function translationSettings() {
  const cap = native();
  if (!cap && !host.Translator) return undefined;
  return {
    target: translationTarget(),
    mobileData: cap ? translationMobileData() : undefined,
  };
}
export function translateButton(text: string): string {
  if (!native() && !host.Translator) return '';
  return ` <button type="button" class="chat-translate btn-quiet" data-translate="${esc(text)}">${t('translate.act')}</button>`;
}
async function detect(text: string, cap: Cap | undefined) {
  if (cap?.nativePromise)
    return (await cap.nativePromise('ChatTranslation', 'detect', { text })).language;
  const model = await host.LanguageDetector?.create();
  if (!model) return;
  try {
    const result = (await model.detect(text))[0];
    return result && result.confidence >= 0.5 ? result.detectedLanguage : undefined;
  } finally {
    model.destroy();
  }
}
async function translate(
  text: string,
  source: string,
  target: string,
  mobileData: boolean,
  cap: Cap | undefined,
) {
  if (cap?.nativePromise) {
    const value = await cap.nativePromise('ChatTranslation', 'translate', {
      text,
      source,
      target,
      mobileData,
    });
    return value.text;
  }
  const model = await host.Translator?.create({ sourceLanguage: source, targetLanguage: target });
  if (!model) throw Error('E_TRANSLATION');
  try {
    return await model.translate(text);
  } finally {
    model.destroy();
  }
}
export function openTranslation(original: string): void {
  const cap = native();
  const target = translationTarget() || LOCALE;
  const names = new Intl.DisplayNames([LOCALE], { type: 'language' });
  const option = (id: string) => new Option(names.of(id) ?? id, id);
  const dialog = document.createElement('dialog');
  dialog.className = 'report-dialog';
  dialog.innerHTML = `<header><h2>${t('translate.title')}</h2><button type="button" class="btn-x btn-cut" data-close aria-label="${t('card.close')}">×</button></header>
    <blockquote></blockquote><p role="status"></p><p data-credit></p>
    <details><summary>${t('translate.source')}</summary><label><select aria-label="${t('translate.source')}"><option value="">${t('translate.choose')}</option></select></label></details>
    <button type="button" class="btn-main btn-cut" data-run hidden>${t(cap ? 'translate.google' : 'translate.act')}</button>`;
  const select = dialog.querySelector('select')!;
  const details = dialog.querySelector('details')!;
  const retry = dialog.querySelector<HTMLButtonElement>('[data-run]')!;
  const out = dialog.querySelector<HTMLElement>('[role=status]')!;
  const credit = dialog.querySelector<HTMLElement>('[data-credit]')!;
  for (const id of CHAT_LANGUAGES) select.add(option(id));
  dialog.querySelector('blockquote')!.textContent = original;
  dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => dialog.close();
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  let revision = 0;
  const show = async () => {
    const request = ++revision;
    const source = select.value;
    retry.hidden = true;
    out.removeAttribute('lang');
    credit.replaceChildren();
    if (!source) {
      out.textContent = t('translate.choose');
      details.open = true;
      return;
    }
    if (source === target) {
      out.textContent = t('translate.same', { language: names.of(target) ?? target });
      return;
    }
    const mobileData = translationMobileData();
    out.textContent = cap && !mobileData ? t('translate.loading-wifi') : t('translate.loading');
    try {
      const result = await translate(original, source, target, mobileData, cap);
      if (!dialog.open || request !== revision) return;
      if (!result) throw Error('E_TRANSLATION');
      out.textContent = result;
      out.lang = target;
      credit.textContent = t('translate.machine');
      if (cap) {
        const link = document.createElement('a');
        const badge = document.createElement('img');
        link.href = 'https://translate.google.com/';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        badge.src = 'powered-by-google-translate.png';
        badge.alt = 'Powered by Google Translate';
        link.append(badge);
        credit.append(document.createElement('br'), link);
      }
    } catch (error) {
      if (!dialog.open || request !== revision) return;
      out.textContent =
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? t('translate.confirm')
          : t('translate.failed');
      retry.hidden = false;
    }
  };
  const run = () => detach('translate chat message', show());
  select.onchange = run;
  retry.onclick = run;
  out.textContent = t('translate.detecting');
  detach(
    'detect chat language',
    (async () => {
      const language = await detect(original, cap).catch(() => undefined);
      if (!dialog.open || revision !== 0) return;
      const source = /^([a-z]{2,3})(?:-[a-z0-9]{1,8})*$/i.exec(language ?? '')?.[1]?.toLowerCase();
      if (source && source !== 'und') {
        if (!Array.from(select.options).some((o) => o.value === source)) select.add(option(source));
        select.value = source;
      }
      await show();
    })(),
  );
}
export function mountChatTranslation(): void {
  document.addEventListener(
    'click',
    (event) => {
      const b =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('button[data-translate]')
          : null;
      if (!b?.dataset.translate) return;
      event.stopPropagation();
      openTranslation(b.dataset.translate);
    },
    true,
  );
}
