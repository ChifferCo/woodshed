// The relay for the dev console's real claude (console/bin/devChatSession.mjs, DEV_CONSOLE_CLAUDE_RELAY=1), as start.sh
// starts it in a session: run.sh on a free port, and the environment claude and statusd find it by.

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const answers = (port) => new Promise((resolve) => {
  const probe = net.connect(port, '127.0.0.1', () => { probe.destroy(); resolve(true); }).on('error', () => resolve(false));
});

/**
 * @param {{port: number, dir: string, say: (line: string) => void}} opts  dir: where the messages being written are kept
 * @returns {Promise<{env: Record<string, string>, close: () => void}|null>}  null when it cannot be used, having said why
 */
export async function startDevRelay({ port, dir, say }) {
  const auth = process.env.WOODSHED_CLAUDE_AUTH;
  if (auth && auth !== 'own') {
    say(`no relay, this session's claude calls Anthropic through the console (${auth})`);
    return null;
  }
  const child = spawn('bash', [path.join(import.meta.dirname, 'run.sh'), String(port), dir], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH } });
  for (const out of [child.stdout, child.stderr]) out.on('data', (chunk) => say(String(chunk).trimEnd()));
  const close = () => { child.kill(); };
  for (let i = 0; i < 50; i++) {
    if (await answers(port)) {
      return {
        // The wrapper's variable in a Woodshed session. Elsewhere the claude on the PATH runs with this address, on a
        // login too: whoever sets the flag asked for the relay, and that pane goes without Remote Control.
        env: { WOODSHED_LIVE_CHAT_DIR: dir, WOODSHED_LIVE_CHAT_PORT: String(port), ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
        close,
      };
    }
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  close();
  say('no relay, it did not start: claude calls Anthropic itself');
  return null;
}
