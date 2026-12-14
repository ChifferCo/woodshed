// The saved Claude home of the dev console's private Claude session that can be made shared (/s/5a0ed001,
// fleet.mjs makeShared), written where the console's home store keeps a private session's own
// (console/homes.mjs, privateSessionHomeName): made-up stand-ins for what a real home holds that must never reach a
// shared session (a Claude login, an MCP sign-in, ~/.claude.json, memory, another conversation) beside the transcript
// of the conversation that may. Make shared on it then writes the shared session's home under `_sessions/<id>`, which
// `tar tzf` lists: the transcript alone.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { privateSessionHomeName } from '../homes.mjs';
import { tarOf } from '../homeSeed.mjs';

export const SHAREABLE = { id: '5a0ed001', owner: 'local', claudeSession: '5a0ed001-0000-4000-8000-00000000c1a0', checkout: '-work-example-repo' };

/** @param {string} homesDir  the local home store's folder (providers/local/homeStore.mjs) */
export function writeShareableHome(homesDir) {
  const mtime = Math.floor(Date.now() / 1000);
  const file = (name, text) => ({ name, body: Buffer.from(text), mtime });
  const transcript = [
    { type: 'user', sessionId: SHAREABLE.claudeSession, message: { role: 'user', content: 'Customers ask why a refund takes a week. Find out where it waits.' } },
    { type: 'assistant', sessionId: SHAREABLE.claudeSession, message: { role: 'assistant', content: 'It waits in the nightly batch: refunds are sent once a day, then the bank takes 5 days.' } },
  ].map((l) => JSON.stringify(l)).join('\n');
  const archive = gzipSync(tarOf([
    file('.claude/.credentials.json', JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-owners-claude-login' }, mcpOAuth: { notion: { accessToken: 'made-up-owners-mcp-sign-in' } } })),
    file('.claude.json', JSON.stringify({ oauthAccount: { emailAddress: 'local@example.invalid' } })),
    file('.claude/CLAUDE.md', 'Made-up memory of the owner\'s: never in a shared session.'),
    file('.claude/settings.json', JSON.stringify({ model: 'opus' })),
    file(`.claude/projects/${SHAREABLE.checkout}/memory/MEMORY.md`, 'Made-up project memory of the owner\'s.'),
    file(`.claude/projects/${SHAREABLE.checkout}/00000000-0000-4000-8000-0000000000aa.jsonl`, '{"type":"user","message":"another conversation of the owner\'s"}'),
    file(`.claude/projects/${SHAREABLE.checkout}/${SHAREABLE.claudeSession}.jsonl`, `${transcript}\n`),
  ]));
  const dest = path.join(homesDir, ...privateSessionHomeName(SHAREABLE.owner, SHAREABLE.id).split('/'), 'claude-home.tar.gz');
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.writeFileSync(dest, archive, { mode: 0o600 });
}
