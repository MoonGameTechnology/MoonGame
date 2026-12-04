import { installFatalHandlers } from '../packages/server/src/fatal';
import { startServer } from '../packages/server/src/main';
import { mailerFromEnv } from '../packages/server/src/mailer';
import { recoveryMailer, registrationMailer } from './recoveryMailer';

// Keep fail-loud handlers in place before transport configuration can reject startup.
installFatalHandlers();
const mailer = mailerFromEnv();
await startServer({ sendRecoveryMail: recoveryMailer(mailer), sendRegistrationMail: registrationMailer(mailer) });
