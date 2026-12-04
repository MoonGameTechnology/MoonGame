import { solveChallenge } from 'altcha-lib/v1';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:tls';

/** Local TLS inbox for smoke tests. It cannot deliver or relay external mail. */
export async function testRegistrationMail() {
  const dir = mkdtempSync(join(tmpdir(), 'averion-test-mail-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.once('exit', cleanup);
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });

  const received = new Map();
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (socket) => {
    let buffer = '';
    let message = '';
    let recipient;
    let receiving = false;
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => {});
    socket.write('220 localhost test inbox\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (receiving) {
          if (line === '.') {
            received.set(recipient, message);
            receiving = false;
            socket.write('250 stored\r\n');
          } else message += line + '\n';
        } else if (line.startsWith('EHLO ')) socket.write('250 localhost\r\n');
        else if (line.startsWith('RCPT TO:')) {
          recipient = /^RCPT TO:<([^<>]+)>/.exec(line)?.[1];
          socket.write('250 recipient\r\n');
        } else if (line === 'DATA') {
          receiving = true;
          message = '';
          socket.write('354 send message\r\n');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  server.unref();

  const messageFor = (email) => {
    const message = received.get(email.toLowerCase());
    if (!message) return undefined;
    const separator = message.indexOf('\n\n');
    if (separator < 0) return undefined;
    const headers = message.slice(0, separator);
    const body = message.slice(separator + 2);
    return /^Content-Transfer-Encoding: base64$/im.test(headers)
      ? Buffer.from(body, 'base64').toString('utf8')
      : body.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  };
  const codeFor = (email) => {
    const code = messageFor(email)?.match(/(?:^|\D)(\d{6})(?!\d)/)?.[1];
    if (!code) throw new Error('Verification code missing from test inbox');
    return code;
  };
  return {
    env: { RESET_BASE_URL: 'https://localhost', SMTP_HOST: '127.0.0.1', SMTP_TLS_MODE: 'implicit',
      SMTP_PORT: String(server.address().port), SMTP_FROM: 'averion@example.test',
      SMTP_TLS_SERVERNAME: 'localhost', SMTP_CA_FILE: cert, SMTP_USER: '', SMTP_PASSWORD: '' },
    codeFor, messageFor,
    async verification(base, email = randomUUID() + '@example.test') {
      const captcha = await fetch(new URL('/auth/registration/captcha', base));
      if (!captcha.ok) throw new Error('Registration captcha unavailable');
      const puzzle = await captcha.json();
      const solution = await solveChallenge(puzzle.challenge, puzzle.salt, 'SHA-256', puzzle.maxnumber).promise;
      if (!solution) throw new Error('Registration challenge failed');
      const response = await fetch(new URL('/auth/registration/code', base), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, challenge: puzzle.challenge, number: solution.number }), signal: globalThis.AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Verification request returned HTTP ${response.status}`);
      return { email, emailTicket: (await response.json()).ticket, emailCode: codeFor(email) };
    },
  };
}
