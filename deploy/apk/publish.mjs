// Host-only pull publisher. No HTTP listener, SSH key, GitHub write token or Docker API.
import { mkdir, readFile, writeFile, rename, symlink, unlink, readdir, realpath, rm, statfs } from 'node:fs/promises';
import { openSync, closeSync, writeSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest, openSignedManifest, LANES, apkName, distribution, CURRENT_SIGNERS } from '../../mobile/apk-manifest.mjs';
import { verifyApk } from '../../mobile/apk-verify.mjs';
const { AbortController } = globalThis;
const REPO = 'https://api.github.com/repos/MoonGameTechnology/MoonGame';
const ALLOWED = new Set(['api.github.com','github.com','objects.githubusercontent.com','release-assets.githubusercontent.com']);
const MAX_APK = 128 * 1024 * 1024;
// Preserve the VPS emergency reserve after the largest allowed staged download.
const DISK_RESERVE = 6 * 1024 ** 3;
const STAGING_METADATA = 1024 * 1024;

/** Manual redirects keep an asset's Location from reaching arbitrary hosts. */
export async function download(url, limit, { fetchImpl = fetch, destination, token } = {}) {
  const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 90000);
  let descriptor;
  try {
    for (let hop=0; hop<6; hop++) {
      const u = new URL(url);
      if (u.protocol !== 'https:' || !ALLOWED.has(u.hostname) || u.username || u.password || (u.port && u.port !== '443')) throw new Error('E_APK_SOURCE');
      const assetApi = u.origin === 'https://api.github.com' &&
        /^\/repos\/MoonGameTechnology\/MoonGame\/releases\/assets\/[1-9][0-9]*$/.test(u.pathname);
      const releaseApi = u.origin === 'https://api.github.com' &&
        /^\/repos\/MoonGameTechnology\/MoonGame\/releases\/(?:tags\/(?:alpha|player)|assets\/[1-9][0-9]*)$/.test(u.pathname);
      const headers = { Accept: u.hostname==='api.github.com' && !assetApi ? 'application/vnd.github+json':'application/octet-stream', 'User-Agent':'MoonGame-APK-publisher' };
      // Private release metadata/assets need a narrowly-scoped read token. Rebuild headers
      // on every redirect so credentials are never forwarded to GitHub's asset CDN.
      if (token && releaseApi) headers.Authorization = `Bearer ${token}`;
      const res = await fetchImpl(u.href, { redirect:'manual', credentials:'omit', signal:abort.signal,
        headers });
      if ([301,302,303,307,308].includes(res.status)) {
        const location = res.headers.get('location'); await res.body?.cancel();
        if (!location) throw new Error('E_APK_SOURCE'); url = new URL(location,u).href; continue;
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        if (releaseApi && [401,403,404].includes(res.status)) throw new Error('E_APK_GITHUB_AUTH');
        throw new Error('E_APK_SOURCE');
      }
      const length = res.headers.get('content-length');
      if (length && Number(length)>limit) { await res.body.cancel(); throw new Error('E_APK_SIZE'); }
      if (destination) descriptor = openSync(destination, 'wx', 0o644);
      const reader = res.body.getReader(); const chunks=[]; const hash=createHash('sha256'); let bytes=0;
      try {
        while (true) {
          const {done,value}=await reader.read(); if(done)break;
          bytes+=value.length; if(bytes>limit)throw new Error('E_APK_SIZE'); hash.update(value);
          if(descriptor!==undefined) { let offset=0; while(offset<value.length)offset+=writeSync(descriptor,value,offset); }
          else chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel().catch(()=>{}); }
      return { bytes, sha256:hash.digest('hex'), ...(destination ? {} : { body:Buffer.concat(chunks) }) };
    }
    throw new Error('E_APK_SOURCE');
  } finally { clearTimeout(timer); if(descriptor!==undefined)closeSync(descriptor); }
}

/** Host-owned current file: signed envelope, or a legacy plain manifest imported by hand.
 *  It may still name the previous APK certificate: that build was published before the
 *  certificate changed, and only its versionCode matters here. */
function currentManifest(text,lane,publicKey) {
  const value=JSON.parse(text);
  const origins = [distribution.origin, "https://77-221-140-87.sslip.io"];
  return typeof value?.payload==='string' ? openSignedManifest(value,lane,publicKey,CURRENT_SIGNERS,origins).manifest : validateManifest(value,lane,CURRENT_SIGNERS,origins);
}

// Keep the active release and the seven most recent other builds in this lane.
async function pruneBuilds(dir) {
  const active = basename(await realpath(join(dir, 'current')));
  const entries = await readdir(dir, { withFileTypes: true });
  const previous = entries
    .filter(entry => entry.isDirectory() && entry.name !== active && /^\d+-[a-f0-9]{7,40}$/.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
  for (const name of previous.slice(7)) await rm(join(dir, name), { recursive: true, force: true });
}

/** Commit immutable files first, then switch ONE pointer shared by JSON and APK. */
export async function installRelease({ root, lane, signed, acquire, verify=verifyApk, checkSpace=true, statfsImpl=statfs, publicKey=distribution.manifestPublicKey }) {
  // Clients verify the same signature; the host refuses to publish what they would refuse.
  const { manifest:m, envelope }=openSignedManifest(signed,lane,publicKey); const dir=join(root,lane); await mkdir(dir,{recursive:true,mode:0o755});
  // A killed process cannot run finally. The systemd oneshot serializes runs;
  // remove only this publisher's random staging names before another attempt.
  for(const name of await readdir(dir))
    if(/^\.(?:incoming|current)-[a-f0-9]{24}$/.test(name))await rm(join(dir,name),{recursive:true,force:true});
  let current;
  try { current=currentManifest(await readFile(join(dir,'current','latest.json'),'utf8'),lane,publicKey); }
  catch(e) { if(e.code!=='ENOENT')throw new Error('E_APK_CURRENT', { cause:e }); }
  if(current && m.versionCode<=current.versionCode) {
    if(m.versionCode===current.versionCode && m.apkSha256!==current.apkSha256)throw new Error('E_APK_VERSION_REUSE');
    await pruneBuilds(dir);
    return false;
  }
  if(checkSpace) {
    const fs=await statfsImpl(root), available=fs.bavail*fs.bsize;
    if(!Number.isFinite(available) || available < DISK_RESERVE+MAX_APK+STAGING_METADATA)throw new Error('E_APK_DISK');
  }
  const stage=join(dir,`.incoming-${randomBytes(12).toString('hex')}`);await mkdir(stage,{mode:0o755});
  const filename=apkName(lane), target=`${m.versionCode}-${m.sha}`, pointer=join(dir,`.current-${randomBytes(12).toString('hex')}`);
  try {
    const result=await acquire(join(stage,filename));
    if(result.sha256!==m.apkSha256 || result.bytes<=0 || result.bytes>MAX_APK)throw new Error('E_APK_DIGEST');
    await verify(join(stage,filename),m);
    await writeFile(join(stage,'latest.json'),JSON.stringify(envelope)+'\n',{flag:'wx',mode:0o644});
    await symlink(filename,join(stage,'latest.apk'));
    // Recover an immutable directory left by an interrupted switch only after
    // verification above; it was never public through the stable pointer.
    await rm(join(dir,target),{recursive:true,force:true});
    await rename(stage,join(dir,target));
    await symlink(target,pointer);await rename(pointer,join(dir,'current'));
    await pruneBuilds(dir);
    return true;
  } finally { await rm(stage,{recursive:true,force:true}); await unlink(pointer).catch(()=>{}); }
}
export async function syncLane(root,lane,{ get=download, publicKey=distribution.manifestPublicKey, verify=verifyApk, statfsImpl=statfs, token }={}) {
  const request=(url,limit,options={})=>get(url,limit,{...options,token});
  const release=JSON.parse((await request(`${REPO}/releases/tags/${lane}`,65536)).body.toString('utf8'));
  if(release.tag_name!==lane || !Array.isArray(release.assets))throw new Error('E_APK_RELEASE');
  const asset=(name)=>release.assets.find(a=>a?.name===name);
  const metadata=asset('version.json'),apk=asset(apkName(lane));
  const prefix=`https://github.com/MoonGameTechnology/MoonGame/releases/download/${lane}/`;
  if(!metadata) {
    // Migration only: an already imported, verified legacy build is unchanged.
    // Never infer/download a new APK from prose when version.json is missing.
    const current=currentManifest(await readFile(join(root,lane,'current/latest.json'),'utf8'),lane,publicKey);
    const vc=/void:versionCode=(\d+)/.exec(release.body||'');
    const sha=/void:sha=([a-f0-9]{7,40})/.exec(release.body||'');
    if(vc && sha && Number(vc[1])===current.versionCode && sha[1]===current.sha) {
      await pruneBuilds(join(root, lane));
      return false;
    }
    throw new Error('E_APK_RELEASE');
  }
  const assetUrl=(asset,name)=>{
    if(!asset || asset.browser_download_url!==prefix+name || !Number.isSafeInteger(asset.id) || asset.id<=0)
      throw new Error('E_APK_RELEASE');
    // Immutable IDs keep the manifest and APK tied to this release snapshot.
    // Rolling-tag browser URLs can serve stale redirects or transient 504s.
    return `${REPO}/releases/assets/${asset.id}`;
  };
  const metadataUrl=assetUrl(metadata,'version.json'),apkUrl=assetUrl(apk,apkName(lane));
  const signed=JSON.parse((await request(metadataUrl,32768)).body.toString('utf8'));
  return installRelease({root,lane,signed,publicKey,verify,statfsImpl,acquire:destination=>request(apkUrl,MAX_APK,{destination})});
}
/** Токен чтения релизов. Рекомендованный — fine-grained PAT (Contents:Read на один
 *  репозиторий). Принимаем и классический/OAuth токен с тем же правом чтения: на хосте
 *  уже есть такой для GHCR, и ожидание нового PAT не должно останавливать раздачу. */
export function validGithubToken(token) {
  return /^(?:github_pat_[A-Za-z0-9_]{20,250}|gh[po]_[A-Za-z0-9]{20,250})$/.test(token);
}
async function main() {
  const root=process.env.APK_PUBLIC_DIR;
  if(process.argv.length!==2 || !root || resolve(root)!==root || root==='/')throw new Error('E_APK_CONFIG');
  const credentialsDir=process.env.CREDENTIALS_DIRECTORY;
  if(!credentialsDir)throw new Error('E_APK_GITHUB_CREDENTIAL');
  let token;
  try { token=(await readFile(join(credentialsDir,'github-token'),'utf8')).trim(); }
  catch { throw new Error('E_APK_GITHUB_CREDENTIAL'); }
  if(!validGithubToken(token))throw new Error('E_APK_GITHUB_CREDENTIAL');
  await mkdir(root,{recursive:true,mode:0o755});
  let failed=false;
  for(const lane of Object.keys(LANES)) {
    try { const changed=await syncLane(root,lane,{token});process.stdout.write(`${lane}: ${changed?'published':'unchanged'}\n`); }
    catch(e) {
      failed=true;
      // Only stable codes, never network response text, paths or credentials.
      const code=e?.message==='E_APK_DISK'?'E_APK_DISK':e?.message==='E_APK_GITHUB_CREDENTIAL'?'E_APK_GITHUB_CREDENTIAL':e?.message==='E_APK_GITHUB_AUTH'?'E_APK_GITHUB_AUTH':'E_APK_PUBLISH';
      process.stderr.write(`${lane}: ${code}\n`);
    }
  }
  if(failed)process.exitCode=1;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(e=>{const code=['E_APK_GITHUB_CREDENTIAL','E_APK_GITHUB_AUTH'].includes(e?.message)?e.message:'E_APK_PUBLISH';process.stderr.write(`${code}\n`);process.exitCode=1;});
