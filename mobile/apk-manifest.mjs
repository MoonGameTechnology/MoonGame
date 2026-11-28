// Shared publication contract. APK clients consume the public projection, not GitHub.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyApk } from './apk-verify.mjs';
export const distribution = JSON.parse(readFileSync(new URL('./distribution.json', import.meta.url), 'utf8'));
export const LANES = Object.freeze({ alpha: 'com.voiddominion.prototype', player: 'com.voiddominion.player' });
export const apkName = (lane) => `void-dominion-${lane}.apk`;
// `signers` lists the APK certificates a manifest may name. New publications accept only
// the current one; the host widens it (CURRENT_SIGNERS) solely to read its own
// already-published build across a one-time certificate change.
export const CURRENT_SIGNERS = Object.freeze([distribution.signerSha256,
  ...(distribution.previousSignerSha256 ? [distribution.previousSignerSha256] : [])]);
export function validateManifest(m, lane, signers = [distribution.signerSha256], origins = [distribution.origin]) {
  if (!Object.hasOwn(LANES, lane) || !m || typeof m !== 'object' ||
      !Number.isInteger(m.versionCode) || m.versionCode <= 0 || m.versionCode > 2100000000 ||
      typeof m.versionName !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(m.versionName) ||
      typeof m.sha !== 'string' || !/^[a-f0-9]{7,40}$/.test(m.sha) ||
      typeof m.notes !== 'string' || m.notes.length > 8192 ||
      !/^[a-f0-9]{64}$/.test(m.apkSha256) || m.appId !== LANES[lane] ||
      !signers.includes(m.signerSha256)) throw new Error('E_APK_MANIFEST');
  const apkPath = `${distribution.basePath}/${lane}/${m.versionCode}-${m.sha}/${apkName(lane)}`;
  if (!origins.some(origin => m.apkUrl === origin + apkPath)) throw new Error('E_APK_MANIFEST');
  // Drop every unknown property before publishing remotely supplied JSON.
  return Object.fromEntries(['versionCode','versionName','sha','notes','apkSha256','appId','signerSha256','apkUrl'].map((k) => [k, m[k]]));
}
export function createManifest({ lane, versionCode, versionName, sha, notes, apkSha256, signerSha256 }) {
  return validateManifest({ versionCode, versionName, sha, notes, apkSha256, signerSha256,
    appId: LANES[lane], apkUrl: `${distribution.origin}${distribution.basePath}/${lane}/${versionCode}-${sha}/${apkName(lane)}` }, lane);
}
// The manifest is signed in CI with a key the VPS never holds (Ed25519, Actions secret
// APK_MANIFEST_SIGNING_KEY). Clients and the host publisher accept it only against the
// public key baked into distribution.json, so a compromised download host cannot point
// an installed APK at other bytes. The signature covers the exact payload bytes.
export function signManifest(m, privateKeyPem) {
  const payload = Buffer.from(JSON.stringify(m), 'utf8');
  return { payload: payload.toString('base64'), signature: sign(null, payload, createPrivateKey(privateKeyPem)).toString('base64') };
}
export function openSignedManifest(envelope, lane, publicKey = distribution.manifestPublicKey, signers = undefined, origins = undefined) {
  if (!envelope || typeof envelope !== 'object' || typeof envelope.payload !== 'string' ||
      typeof envelope.signature !== 'string' || typeof publicKey !== 'string' ||
      !/^[A-Za-z0-9+/]{43}=$/.test(publicKey)) throw new Error('E_APK_MANIFEST');
  const payload = Buffer.from(envelope.payload, 'base64'), signature = Buffer.from(envelope.signature, 'base64');
  if (payload.toString('base64') !== envelope.payload || signature.length !== 64) throw new Error('E_APK_MANIFEST');
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKey, 'base64').toString('base64url') }, format: 'jwk' });
  if (!verify(null, payload, key, signature)) throw new Error('E_APK_SIGNATURE');
  return { manifest: validateManifest(JSON.parse(payload.toString('utf8')), lane, signers, origins), envelope: { payload: envelope.payload, signature: envelope.signature } };
}
async function main() {
  const [apk, out] = process.argv.slice(2);
  if (!apk || !out || process.argv.length !== 4) throw new Error('E_APK_CONFIG');
  // Older APKs require this field. Keep it empty: commit subjects and other
  // build metadata must never become player-facing update copy.
  const notes = '';
  const m = createManifest({ lane: process.env.RELEASE_TAG, versionCode: Number(process.env.VOID_VC),
    versionName: process.env.VOID_VN, sha: process.env.VOID_SHA, notes,
    signerSha256: process.env.VOID_SIGNER_CERT_SHA256,
    apkSha256: createHash('sha256').update(readFileSync(apk)).digest('hex') });
  await verifyApk(apk, m);
  if (!process.env.APK_MANIFEST_SIGNING_KEY) throw new Error('E_APK_SIGNING_KEY');
  const envelope = signManifest(m, process.env.APK_MANIFEST_SIGNING_KEY);
  // Fails when the secret does not pair with the committed public key.
  openSignedManifest(envelope, process.env.RELEASE_TAG);
  writeFileSync(out, JSON.stringify(envelope)+'\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { process.stderr.write(`${/^E_APK_[A-Z_]+$/.test(e?.message) ? e.message : 'E_APK_VERIFY'}\n`); process.exitCode=1; });
