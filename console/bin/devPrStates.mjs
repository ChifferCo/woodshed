// DEV_CONSOLE_PR_STATES=1: pull request chips with a state, for Home and the rail, on the dev console, which otherwise
// reads none (polling is off, and it has no GitHub App). Two made-up pieces, neither of which reaches GitHub:
//
// - a GitHub broker on loopback (githubBroker.mjs's contract) that lends whatever token is asked for, a made-up one, so
//   the console has GitHub access and its chip reader runs (installation.mjs, every 10 s);
// - the stand-in gh's answer to that reader's query (github.mjs pullStatuses), from a states file read at each call.
//
// The file is the made-up GitHub: change a pull request's state while the dev console runs and its chip, Home's
// summary and the marks in its chat follow within a minute, as for a real one (prChips.mjs reads an open one each minute):
//
//   node console/bin/devPrStates.mjs <states file> <number> draft|running|failing|changes|approved|merged
//
// The dev console prints where the file is. `devPrStates.mjs <states file> answer <query>` is the stand-in gh's answer.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from '../../shared/isMain.mjs';

// Each kind of pull request, as GitHub would answer the reader: its state, review and checks.
export const PRESETS = {
  draft: { state: 'OPEN', isDraft: true, reviewDecision: null, checks: { pass: 31, fail: 0, pending: 15 } },
  running: { state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED', checks: { pass: 31, fail: 0, pending: 15 } },
  failing: { state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED', checks: { pass: 44, fail: 2, pending: 0 } },
  changes: { state: 'OPEN', isDraft: false, reviewDecision: 'CHANGES_REQUESTED', checks: { pass: 46, fail: 0, pending: 0 } },
  approved: { state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', checks: { pass: 46, fail: 0, pending: 0 } },
  merged: { state: 'MERGED', isDraft: false, reviewDecision: 'APPROVED', checks: { pass: 46, fail: 0, pending: 0 } },
};

// The made-up sessions' pull requests, by the session's title (devConsole.mjs gives @local's these when the states are
// on): one of each kind Home sorts, so its Needs a fix, Ready to merge and In progress each have a row.
export const DEV_PRS = {
  26329: { title: 'Move invoice totals to the server', preset: 'approved' },
  26340: { title: 'Pause the importer when the queue drains', preset: 'failing' },
  26352: { title: 'Session names on Codex', preset: 'changes' },
  26700: { title: 'Crowded pane bar with a long session name to see what gives way', preset: 'draft' },
  // A stand-in claude's (devConsole.mjs, /s/c1a0de0f): Home's Tell it to fix reaches it.
  26343: { title: 'Keep the time zone on recurring invoices', preset: 'failing' },
};

/** @returns {object}  a pullRequest node as github.mjs's PR_STATUS_FIELDS reads it */
export function nodeOf(number, { title = '', preset = 'running' } = {}) {
  const p = PRESETS[preset] ?? PRESETS.running;
  const runs = (n, status, conclusion) => Array.from({ length: n }, () => ({ status, conclusion }));
  const contexts = [...runs(p.checks.pass, 'COMPLETED', 'SUCCESS'), ...runs(p.checks.fail, 'COMPLETED', 'FAILURE'), ...runs(p.checks.pending, 'IN_PROGRESS', null)];
  return {
    number, title, state: p.state, isDraft: p.isDraft, reviewDecision: p.reviewDecision, mergeQueueEntry: null,
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: contexts } } } }] },
  };
}

/**
 * The answer to a pullStatuses query: every number it asks for (`pr123: pullRequest(number: 123)`), null for one the
 * file does not have, as GitHub answers a number with no pull request.
 * @returns {object}
 */
export function answerFor(query, states) {
  const repository = {};
  for (const [, alias, number] of String(query).matchAll(/(pr\d+): pullRequest\(number: (\d+)\)/g)) {
    repository[alias] = states[number] ? nodeOf(Number(number), states[number]) : null;
  }
  return { data: { repository } };
}

/**
 * Starts the made-up broker and writes the states file.
 * @param {string} dir  the dev console's state folder
 * @returns {Promise<{env: Record<string, string>, statesFile: string, answer: string, close: () => void}>}  `env`
 *   gives the console the broker; `answer` is this script, for the stand-in gh to run
 */
export async function startDevPrStates(dir) {
  const statesFile = path.join(dir, 'pr-states.json');
  fs.writeFileSync(statesFile, `${JSON.stringify(DEV_PRS, null, 2)}\n`);
  const tokenFile = path.join(dir, 'broker-token');
  fs.writeFileSync(tokenFile, 'dev-broker-bearer', { mode: 0o600 });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let asked = {};
      try {
        asked = JSON.parse(body || '{}');
      } catch {
        // An ask that is no JSON is answered as an empty one.
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      // Exactly what was asked, as a broker that may lend it answers: the console refuses a token wider or narrower.
      res.end(JSON.stringify({ token: 'dev-made-up-token', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), permissions: asked.permissions ?? {} }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    env: { WOODSHED_GITHUB_BROKER_URL: `http://127.0.0.1:${server.address().port}/token`, WOODSHED_GITHUB_BROKER_TOKEN_FILE: tokenFile },
    statesFile,
    answer: fileURLToPath(import.meta.url),
    close: () => server.close(),
  };
}

if (isMain(import.meta.url)) {
  const [file, what, arg] = process.argv.slice(2);
  if (what === 'answer') {
    process.stdout.write(JSON.stringify(answerFor(arg, JSON.parse(fs.readFileSync(file, 'utf8')))));
  } else if (file && /^\d+$/.test(what ?? '') && PRESETS[arg]) {
    const states = JSON.parse(fs.readFileSync(file, 'utf8'));
    states[what] = { ...states[what], preset: arg };
    fs.writeFileSync(file, `${JSON.stringify(states, null, 2)}\n`);
    console.log(`#${what} is ${arg} now: its chip follows at the console's next read of it, within a minute`);
  } else {
    console.error(`usage: devPrStates.mjs <states file> <number> ${Object.keys(PRESETS).join('|')}`);
    process.exit(2);
  }
}
