import { testMailbox } from '../../../scripts/testMailbox.mjs';
import { describe, expect, it } from 'vitest';
import { mailerFromEnv } from './mailer';

it('refuses incomplete delivery and plaintext/invalid configurations', () => {
  expect(mailerFromEnv({})).toBeUndefined();
  expect(() => mailerFromEnv({ RESET_BASE_URL: 'https://play.example' })).toThrow('E_MAIL_CONFIG');
  const env = {
    RESET_BASE_URL: 'https://play.example',
    SMTP_HOST: 'localhost',
    SMTP_FROM: 'reset@example.test',
  };
  for (const bad of [
    { SMTP_TLS_MODE: 'none' },
    { SMTP_USER: 'u' },
    { SMTP_FROM: 'a@example.test,b@example.test' },
    { SMTP_FROM: 'reset@' + 'example.'.repeat(1000) + 'test' },
    { SMTP_FROM: '!@!.' + '!.'.repeat(1000) + '\n' },
    { PROD: '1', RESET_BASE_URL: 'http://play.example' },
  ]) {
    expect(() => mailerFromEnv({ ...env, ...bad })).toThrow('E_MAIL_CONFIG');
  }
});

describe('real local SMTP over verified TLS', () => {
  it('delivers a reset message, rejects foreign TLS identity and header injection', async () => {
    const { env, delivered, close } = await testMailbox();
    const msg = {
      to: 'player@example.test',
      subject: 'Password reset',
      text: 'https://play.example/?reset=synthetic-token',
    };
    try {
      await mailerFromEnv(env)!(msg);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toContain('reset=synthetic-token');
      await expect(
        mailerFromEnv({ ...env, SMTP_TLS_SERVERNAME: 'wrong.invalid' })!(msg),
      ).rejects.toThrow('E_MAIL_DELIVERY');
      await expect(mailerFromEnv({ ...env, SMTP_CA_FILE: undefined })!(msg)).rejects.toThrow(
        'E_MAIL_DELIVERY',
      );
      for (const to of [
        'a@example.test\r\nBcc: b@example.test',
        'a@@example.test',
        'a@example',
        'a@.test',
        'a@example.test.',
        'a@' + 'example.'.repeat(1000) + 'test',
        '!@!.' + '!.'.repeat(1000) + '\n',
      ]) {
        await expect(mailerFromEnv(env)!({ ...msg, to })).rejects.toThrow('E_MAIL_ADDRESS');
      }
      expect(delivered).toHaveLength(1);
    } finally {
      await close();
    }
  });
});
