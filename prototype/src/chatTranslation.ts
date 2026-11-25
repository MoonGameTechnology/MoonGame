import { detach } from './detach';
import { LOCALE, t } from '../../localization/runtime';
import { esc } from './format';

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
  const cap = native(),
    target = LOCALE;
  const dialog = document.createElement('dialog');
  dialog.className = 'report-dialog';
  const names = new Intl.DisplayNames([target], { type: 'language' });
  const option = (id: string) => new Option(names.of(id) ?? id, id);
  dialog.innerHTML = `<header><h2>${t('translate.title')}</h2><button type="button" class="btn-x btn-cut" data-close aria-label="${t('card.close')}">×</button></header>
    <blockquote></blockquote><label>${t('translate.source')}<select><option value="">${t('translate.choose')}</option></select></label>
    ${cap ? `<label><input type="checkbox"> ${t('translate.mobile')}</label>` : ''}
    <button type="button" class="btn-main btn-cut" data-run>${t(cap ? 'translate.google' : 'translate.act')}</button><p role="status"></p><p data-credit></p>`;
  const select = dialog.querySelector('select')!,
    go = dialog.querySelector<HTMLButtonElement>('[data-run]')!,
    out = dialog.querySelector<HTMLElement>('[role=status]')!;
  for (const id of [
    'en',
    'ru',
    'de',
    'es',
    'pl',
    'fr',
    'uk',
    'pt',
    'it',
    'tr',
    'ja',
    'ko',
    'zh',
    'ar',
    'hi',
  ])
    select.add(option(id));
  const credit = dialog.querySelector<HTMLElement>('[data-credit]')!;
  dialog.querySelector('blockquote')!.textContent = original;
  dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => dialog.close();
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  const show = async () => {
    const source = select.value;
    if (!source) {
      out.textContent = t('translate.choose');
      return;
    }
    credit.textContent = '';
    if (source === target) {
      out.textContent = t('translate.same');
      return;
    }
    go.disabled = true;
    select.disabled = true;
    out.textContent = t('translate.loading');
    try {
      const translated = await translate(
        original,
        source,
        target,
        !!dialog.querySelector('input')?.checked,
        cap,
      );
      if (!translated) throw Error('E_TRANSLATION');
      out.textContent = translated;
      out.lang = target;
      credit.textContent = t('translate.machine');
      if (cap) {
        const link = document.createElement('a'),
          badge = document.createElement('img');
        link.href = 'https://translate.google.com/';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        badge.src = 'powered-by-google-translate.png';
        badge.alt = 'Powered by Google Translate';
        link.append(badge);
        credit.append(document.createElement('br'), link);
      }
    } catch {
      out.textContent = t('translate.failed');
    } finally {
      go.disabled = false;
      select.disabled = false;
    }
  };
  let manuallyChosen = false;
  select.onchange = () => {
    manuallyChosen = true;
  };
  go.onclick = () => detach('translate chat message', show());
  void detect(original, cap)
    .then((language) => {
      if (
        !dialog.isConnected ||
        manuallyChosen ||
        !language ||
        language === 'und' ||
        !/^([a-z]{2,3})(-[a-zA-Z]{2,8})*$/.test(language)
      )
        return;
      const source = language.split('-')[0]!;
      if (!Array.from(select.options).some((o) => o.value === source)) select.add(option(source));
      select.value = source;
      // Desktop may require a fresh user gesture to start a model download.
      if (cap && source === target) out.textContent = t('translate.same');
    })
    .catch(() => {
      if (dialog.isConnected && !select.value) out.textContent = t('translate.choose');
    });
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
