import { registerAuthApi, authRateFromEnv, configFromEnv, mailerFromEnv, type UserStore } from '../packages/server/src/index';
import type { AuthHooks } from '../packages/server/src/authGateway';
import { registerVkLogin, vkLoginConfig, vkRegistrationVerifier } from '../packages/server/src/vkOAuth';
import { mountDiscordOAuth } from '../packages/server/src/discordOAuth';
import { recoveryMailer } from '../scripts/recoveryMailer';

export function mountAuthRoutes(app: Parameters<typeof registerAuthApi>[0], users: UserStore, hooks: AuthHooks, durable: boolean) {
  const cfg = configFromEnv(process.env);
  if (!cfg.signSession || !cfg.verifySession) throw new Error('E_AUTH_CONFIG');
  const vk = vkLoginConfig(process.env);
  const mail = mailerFromEnv();
  const verifyRegistration = registerAuthApi(app, {
    users, securityAudit: hooks.audit,
    verifyVkRegistration: vk ? vkRegistrationVerifier(vk) : undefined,
    onRegistered: hooks.registered, onSessionsRevoked: hooks.revoked, onPasswordChanged: hooks.revoked,
    sendRecoveryMail: recoveryMailer(mail), registrationMail: mail ?? null,
    signSession: cfg.signSession, verifySession: cfg.verifySession,
    accountDeletionEnabled: durable && process.env.ACCOUNT_DELETION_ENABLED === '1',
    ...authRateFromEnv(process.env),
    ...(cfg.signReset && cfg.verifyReset && cfg.resetBaseUrl
      ? { signReset: cfg.signReset, verifyReset: cfg.verifyReset, resetBaseUrl: cfg.resetBaseUrl }
      : {}),
  });
  if (vk) registerVkLogin(app, vk, users, cfg.signSession);
  mountDiscordOAuth(app, {
    verifyRegistration, users, signSession: cfg.signSession,
    onRegistered: hooks.registered, fallbackOrigin: cfg.allowedOrigins?.[0],
  });
}
