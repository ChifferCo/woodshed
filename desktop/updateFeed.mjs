#!/usr/bin/env node
// Writes the file a macOS app looks at for updates (updates.mjs), in the form Squirrel.Mac reads from a static server.
// releaseMac.sh runs it once the zip is made.
//
//   node updateFeed.mjs <version> <the zip> <the zip's address once released>  > mac-update.json
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** @param {{version: string, url: string, sha256: string, size: number}} release */
export function feedFor({ version, url, sha256, size }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`not a version: ${version}`);
  return { currentRelease: version, releases: [{ version, updateTo: { version, name: version, notes: '', url, sha256, size } }] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [version, zip, url] = process.argv.slice(2);
  if (!url) {
    console.error('usage: updateFeed.mjs <version> <zip> <url>');
    process.exit(2);
  }
  const bytes = readFileSync(zip);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  console.log(JSON.stringify(feedFor({ version, url, sha256, size: bytes.length }), null, 2));
}
