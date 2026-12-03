// Takes an Antigravity CLI login file's JSON on stdin and removes its token values from every text file under the folder
// given (the review's own output), so a reviewer's report cannot carry a login that agy was prompted to quote. Exits 0 after
// scrubbing; prints only a count, never a value.
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** @returns {string[]} the secret strings of a login file: its refresh and access tokens, when long enough to be tokens */
export function loginSecrets(text) {
  let login;
  try {
    login = JSON.parse(text);
  } catch {
    return [];
  }
  return [login?.token?.refresh_token, login?.token?.access_token].filter((v) => typeof v === 'string' && v.length >= 8);
}

// Shapes of Google's own tokens, for a refreshed access token agy wrote that is not the one it was given.
const GOOGLE_TOKEN_SHAPES = [/ya29\.[A-Za-z0-9._-]{20,}/g, /1\/\/[A-Za-z0-9._-]{20,}/g];

/** Replaces each secret in every file under `dir` (up to 20 MB each). @returns {number} the files changed */
export function scrubDir(dir, secrets) {
  let changed = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) { changed += scrubDir(path, secrets); continue; }
    if (!info.isFile() || info.size > 20_000_000) continue;
    const before = readFileSync(path, 'utf8');
    let after = before;
    for (const secret of secrets) after = after.split(secret).join('[removed: a login]');
    for (const shape of GOOGLE_TOKEN_SHAPES) after = after.replace(shape, '[removed: a login]');
    if (after !== before) { writeFileSync(path, after); changed += 1; }
  }
  return changed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let input = '';
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    const secrets = loginSecrets(input);
    // Nothing to match against means the login could not be read: say so, so the review publishes nothing of agy's.
    if (!secrets.length) { console.error('scrubLogin: no token in the login given'); process.exit(1); }
    const changed = scrubDir(process.argv[2], secrets);
    console.log(`scrubLogin: ${changed} file(s) held the login and were cleaned`);
  });
}
