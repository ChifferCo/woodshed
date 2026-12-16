// Knowing of a newer CLI, and moving to it: `woodshed update`, and the one line after a command that says one is out.
//
// The installer (cli/README.md, "Updates") puts each release in <prefix>/releases/<sha256>/, points <prefix>/current
// at it, and writes install.json in the release: its sha256 and the manifest it came from. The manifest is a small JSON
// file, {"sha256": "<hex>", "url": "<the release's tarball, absolute or relative to the manifest>"}, so the CLI updates
// from wherever it was installed from, and a release is known by its sha256 alone (package.json's version stays put).
// A CLI with no install.json (run from a checkout, or by an older installer) has nothing to update: it says so.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHA256 = /^[0-9a-f]{64}$/;
// The background check must never hold up a command: it gets this long from the command's start, and says nothing
// when it runs out. `woodshed update` waits longer, as a person asked for it.
export const CHECK_MS = 1500;
const UPDATE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
// A release is a few hundred KB; this only stops an answer that never ends from filling the disk.
const MAX_BYTES = 64 * 1024 * 1024;

/** The first 12 hex of a release's sha256: how a person sees a release. */
export const short = (sha256) => String(sha256).slice(0, 12);

/** https anywhere, plain http only to this machine (a test's or a person's own server). */
function allowedUrl(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) return url;
  return null;
}

/**
 * The installation this CLI runs from, or null when the installer did not put it there.
 * @param {string} [root]  the package's root: the folder above cli/
 * @returns {{prefix: string, release: string, sha256: string, manifest: string}|null}  `sha256` is what `current`
 *          points at now, which a newer install may have moved since this process started
 */
export function installation(root = path.resolve(import.meta.dirname, '..')) {
  try {
    const release = fs.realpathSync(root);
    if (path.basename(path.dirname(release)) !== 'releases') return null;
    const prefix = path.dirname(path.dirname(release));
    const current = fs.realpathSync(path.join(prefix, 'current'));
    const about = JSON.parse(fs.readFileSync(path.join(current, 'install.json'), 'utf8'));
    if (!SHA256.test(about?.sha256 ?? '') || path.basename(current) !== about.sha256 || !allowedUrl(about.manifest)) return null;
    return { prefix, release: current, sha256: about.sha256, manifest: about.manifest };
  } catch {
    return null;
  }
}

/**
 * The newest release, as its manifest says.
 * @returns {Promise<{sha256: string, url: string}>}  throws, with a message for a person, when it cannot say
 */
export async function latest(manifest, { fetch: fetchFn = globalThis.fetch, signal, userAgent = 'woodshed-cli' } = {}) {
  const res = await fetchFn(manifest, { headers: { accept: 'application/json', 'user-agent': userAgent }, redirect: 'error', signal });
  if (res.status !== 200) throw new Error(`${manifest} answered ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${manifest} is not a release manifest`);
  }
  const url = typeof body?.url === 'string' && allowedUrl(new URL(body.url, manifest).href);
  if (!SHA256.test(body?.sha256 ?? '') || !url) throw new Error(`${manifest} is not a release manifest`);
  return { sha256: body.sha256, url: url.href };
}

// update-check.json, beside current: when the manifest was last asked, what it said, and when a person was last told.
function readCheck(prefix) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(prefix, 'update-check.json'), 'utf8'));
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

function writeCheck(prefix, saved) {
  const file = path.join(prefix, 'update-check.json');
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(saved)}\n`);
  fs.renameSync(temp, file);
}

/**
 * Whether this run may look for a newer CLI: never into --json, a script's or CI's run, or a stderr nobody reads.
 * @param {{json: boolean, command: string|null, env: object, isTerminal: boolean}} run
 */
export function mayCheck({ json, command, env, isTerminal }) {
  if (json || !isTerminal) return false;
  if (env.CI || env.WOODSHED_NO_UPDATE_CHECK === '1') return false;
  // update says it itself; the tunnel's stderr is the session line's own.
  return command !== 'update' && command !== 'tunnel';
}

/**
 * Started with the command, so its wait runs alongside it; `notice()` after the command's own output gives the line
 * to print, or null. Asks the manifest at most once a day, and says a newer one is out at most once a day. Whatever
 * fails (no network, a manifest that does not read, a folder it cannot write) is silent.
 * @returns {{notice: () => Promise<string|null>}}
 */
export function startCheck({ root, fetch: fetchFn = globalThis.fetch, now = Date.now, timeoutMs = CHECK_MS, userAgent } = {}) {
  const quiet = { notice: async () => null };
  const here = installation(root);
  if (!here) return quiet;
  const saved = readCheck(here.prefix);
  const fresh = Number.isFinite(saved.checkedAt) && now() - saved.checkedAt < DAY_MS && now() >= saved.checkedAt;
  const asked = fresh ? Promise.resolve(saved.latest ?? null) : (async () => {
    // Kept even when the answer fails, so a network that is down costs one wait a day, not one a command.
    let found = null;
    try {
      found = await latest(here.manifest, { fetch: fetchFn, signal: AbortSignal.timeout(timeoutMs), userAgent });
    } catch {
      // Said by nothing: a check that fails is no business of the command's.
    }
    return found;
  })();
  return {
    async notice() {
      try {
        const found = await asked;
        const record = fresh ? saved : { ...saved, checkedAt: now(), latest: found };
        const due = found && SHA256.test(found.sha256 ?? '') && found.sha256 !== here.sha256
          && !(Number.isFinite(record.toldAt) && now() - record.toldAt < DAY_MS && now() >= record.toldAt);
        if (due) record.toldAt = now();
        if (!fresh || due) writeCheck(here.prefix, record);
        return due ? `A newer woodshed CLI is out (you have ${short(here.sha256)}, latest ${short(found.sha256)}). Run woodshed update.` : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * Moves the installation to the newest release, as the installer does: the tarball checked against the manifest's
 * sha256, unpacked into a folder of its own, given its install.json, renamed into releases/, then `current` swapped
 * by a rename, so a command started meanwhile runs one whole release or the other.
 * @returns {Promise<{status: 'updated'|'up-to-date', from: string, to: string, host: string}>}
 */
export async function update({ root, fetch: fetchFn = globalThis.fetch, now = Date.now, userAgent = 'woodshed-cli', onDownload = () => {}, fail }) {
  const here = installation(root);
  if (!here) {
    throw fail('This woodshed CLI was not installed by the installer (it runs from a checkout, or an installer from before updates), so it cannot update itself. Run the installer again, or git pull in the checkout.', { status: 'not-installed' });
  }
  const host = new URL(here.manifest).host;
  let found;
  try {
    found = await latest(here.manifest, { fetch: fetchFn, signal: AbortSignal.timeout(UPDATE_MS), userAgent });
  } catch (err) {
    throw fail(`could not learn the latest CLI from ${here.manifest}: ${err.cause?.message ?? err.message}`);
  }
  // What the manifest said is the daily check's answer too, so the next command does not ask it again.
  const record = () => {
    try {
      writeCheck(here.prefix, { ...readCheck(here.prefix), checkedAt: now(), latest: found });
    } catch {
      // Only the daily check's memory: the next check asks again.
    }
  };
  if (found.sha256 === here.sha256) {
    record();
    return { status: 'up-to-date', from: here.sha256, to: here.sha256, host };
  }
  onDownload(host);
  const stage = fs.mkdtempSync(path.join(here.prefix, '.install-'));
  try {
    let bytes;
    try {
      const res = await fetchFn(found.url, { headers: { 'user-agent': userAgent }, redirect: 'error', signal: AbortSignal.timeout(UPDATE_MS) });
      if (res.status !== 200) throw new Error(`${found.url} answered ${res.status}`);
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      throw fail(`could not download ${found.url}: ${err.cause?.message ?? err.message}`);
    }
    if (bytes.length > MAX_BYTES) throw fail(`${found.url} is larger than a CLI release can be`);
    if (createHash('sha256').update(bytes).digest('hex') !== found.sha256) {
      throw fail('The download failed its SHA-256 check, so nothing changed. Try again later.', { status: 'checksum' });
    }
    const archive = path.join(stage, 'archive.tgz');
    fs.writeFileSync(archive, bytes);
    try {
      execFileSync('tar', ['-xzf', archive, '-C', stage], { stdio: ['ignore', 'ignore', 'pipe'] });
      fs.accessSync(path.join(stage, 'package/cli/woodshed.mjs'), fs.constants.X_OK);
    } catch {
      throw fail('The downloaded CLI did not unpack whole, so nothing changed.');
    }
    fs.writeFileSync(path.join(stage, 'package/install.json'), `${JSON.stringify({ sha256: found.sha256, manifest: here.manifest })}\n`);
    const release = path.join(here.prefix, 'releases', found.sha256);
    try {
      fs.renameSync(path.join(stage, 'package'), release);
    } catch (err) {
      // Installed already, by an install or update that ran at the same time: that one is whole, and used as it is.
      if (!['ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
      if (!fs.existsSync(path.join(release, 'install.json'))) fs.copyFileSync(path.join(stage, 'package/install.json'), path.join(release, 'install.json'));
    }
    // Unlike a link made in place, a rename replaces current in one step, and never follows it into the old release.
    fs.symlinkSync(release, path.join(stage, 'current'));
    fs.renameSync(path.join(stage, 'current'), path.join(here.prefix, 'current'));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  record();
  return { status: 'updated', from: here.sha256, to: found.sha256, host };
}
