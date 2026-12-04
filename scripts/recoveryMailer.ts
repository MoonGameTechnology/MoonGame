import type { RegistrationMailer } from '../packages/server/src/registrationEmail';
import { LOCALE_SOURCES } from '../localization/bundles';
import { DEFAULT_LOCALE, isLocaleId } from '../localization';
import type { Mailer, RecoveryMailer } from '../packages/server/src/authApi';

/** Host presentation adapter: each delivery selects its own locale, without global state. */
export function recoveryMailer(sendMail: Mailer | undefined): RecoveryMailer | undefined {
  if (!sendMail) return undefined;
  return ({ to, locale: requested, params: { link } }) => {
    const locale = isLocaleId(requested) ? requested : DEFAULT_LOCALE;
    const message = (key: string): string =>
      LOCALE_SOURCES[locale][key] ?? LOCALE_SOURCES[DEFAULT_LOCALE][key] ?? key;
    return sendMail({
      to,
      subject: message('auth.recovery-mail.subject'),
      text: message('auth.recovery-mail.text').replace('{link}', () => link),
    });
  };
}

export function registrationMailer(sendMail: Mailer | undefined): RegistrationMailer | undefined {
  if (!sendMail) return undefined;
  return ({ to, locale: requested, code }) => {
    const locale = isLocaleId(requested) ? requested : DEFAULT_LOCALE;
    const message = (key: string) => LOCALE_SOURCES[locale][key] ?? LOCALE_SOURCES[DEFAULT_LOCALE][key] ?? key;
    return sendMail({
      to,
      subject: message('auth.registration-mail.subject'),
      text: message('auth.registration-mail.text').replace('{code}', () => code),
    });
  };
}
