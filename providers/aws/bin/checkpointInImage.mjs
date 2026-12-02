#!/usr/bin/env node
// agentsInImage.mjs's copy for the resume of a session whose pull request merged and whose branch GitHub deleted
// (statusd.mjs, checkpoint with `branch: false`; entrypoint.sh, fetchBranch and checkoutBranch): a coding session's
// whole start runs in the real session image with the environment ECS would give it (the fleet builds its env, the ECS
// launcher's allowlist filters it, the task definition's variables are added), and the console's real session API
// answers it from here with a stand-in owner, as agentsInImage.mjs does.
//
// GitHub is stood in for by a scratch bare repo served from this computer with `git daemon`: the default branch is
// this checkout's origin/main, the session's branch is made on it and then deleted, as a merge does, and its stop's
// work is put on refs/woodshed/checkpoints/<session id>. The container's git reaches it through an insteadOf on the
// project repo's GitHub URL (GIT_CONFIG_COUNT), so nothing is pushed to, or fetched from, GitHub. Each case starts a
// container of its own:
//   checkpoint  the branch is gone, the ref holds the work: the start log says `Resumed the checkpoint of a closed pull
//               request`, and the checkout holds the ref's file
//   no-ref      the branch is gone and no ref was pushed (a stop with nothing the remote lacked): `Created branch from
//               the default branch`
//   reopened    the branch is still there and the ref is ahead of it (closed, then reopened): `Moved the branch to the
//               checkpoint of a closed pull request`
//   pr          a pull request session (PR=7) whose branch is gone: `gh pr checkout` fails, and the start checks out
//               refs/pull/7/head (`Checked out the head of a PR whose branch is gone`), then moves to the ref. gh is a
//               stand-in put ahead of the image's, since the scratch remote is no GitHub: its `pr checkout` fetches the
//               branch by name, as gh does, and `pr view` names the branch
// and prints PASSED or FAILED with each container's log.
//
//   node woodshed/providers/aws/bin/checkpointInImage.mjs <image> [case ...]
//
// The checkout's session/ and shared/ are copied over the image's, to try a start change before the image is built.
// Needs Docker and `git daemon` here. IN_IMAGE_CONSOLE_HOST is the address the container reaches this computer at
// (default host.docker.internal); in a container beside the session's, its own address on their network.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { sessionOverrides } from '../ecsLauncher.mjs';
import { createFleet } from '../../../console/fleet.mjs';
import { createSessionApi } from '../../../console/sessionApi.mjs';
import { taskDefinitionEnv } from './askInImageEnv.mjs';

const CASES = ['checkpoint', 'no-ref', 'reopened', 'pr'];
const PR_NUMBER = 7;
const PR_BRANCH = 'in-image/pr-branch';
const [IMAGE, ...picked] = process.argv.slice(2);
if (!IMAGE || picked.some((c) => !CASES.includes(c))) {
  console.error(`usage: checkpointInImage.mjs <image> [${CASES.join('|')} ...]`);
  process.exit(2);
}
const PORT = 7699;
const GIT_PORT = 9418;
const CONTAINER = 'woodshed-checkpoint-in-image';
const START_WAIT_MS = 10 * 60_000;
const HOST = process.env.IN_IMAGE_CONSOLE_HOST || 'host.docker.internal';
const WOODSHED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// Made up: the container's clone of it is rewritten to the scratch remote.
const REPO = 'example-org/checkpoint-in-image';

const EXPECT = {
  checkpoint: { line: /Resumed the checkpoint of a closed pull request/, files: ['pushed.txt', 'wip.txt'] },
  'no-ref': { line: /Created branch from the default branch/, files: [], absent: ['pushed.txt', 'wip.txt'] },
  reopened: { line: /Moved the branch to the checkpoint of a closed pull request/, files: ['pushed.txt', 'wip.txt'] },
  pr: { line: /Checked out the head of a PR whose branch is gone[\s\S]*Moved the branch to the checkpoint of a closed pull request/, files: ['pushed.txt', 'wip.txt'] },
};

// gh as the start uses it for a pull request, against the scratch remote: `pr checkout` fetches the branch by name, as
// gh does (and fails once it is gone), `pr view` names it. Anything else goes to the image's gh.
const STAND_IN_GH = `#!/bin/bash
if [ "$1 $2" = "pr checkout" ]; then
  git fetch --quiet origin "+refs/heads/${PR_BRANCH}:refs/remotes/origin/${PR_BRANCH}" && git checkout --quiet -B "${PR_BRANCH}" "origin/${PR_BRANCH}"
  exit $?
fi
if [ "$1 $2" = "pr view" ]; then echo "${PR_BRANCH}"; exit 0; fi
exec /usr/local/bin/gh "$@"
`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function sessionEnv(kase) {
  const started = [];
  const launcher = {
    kind: 'fake',
    refFor: (id) => `c-${id}`,
    async start(id, env) { started.push(env); return { ref: `c-${id}`, host: '127.0.0.1', termPort: 1, statusPort: 2 }; },
    async taskState() { return { alive: true }; },
    async logTail() { return ''; },
    async stop() {},
  };
  const config = {
    repo: REPO, label: 'woodshed', publicUrl: 'https://woodshed.example', maxRunning: 5,
    limits: { idleMs: 3_600_000, lifetimeMs: 3_600_000, startTimeoutMs: 900_000 },
    sessionEnv: {}, ghToken: null, pollMs: 30_000, fallbackPollMs: 300_000, maxPrivatePerPerson: 3,
  };
  const fleet = createFleet({ config, store: { state: { sessions: [], github: null }, save() {} }, launcher, github: {}, statusd: async () => ({}) });
  const session = await fleet.createSession({
    ...(kase === 'pr' ? { kind: 'pr', number: PR_NUMBER, branch: PR_BRANCH } : { kind: 'task', number: null }), title: 'checkpointInImage', startedBy: 'in-image', trigger: 'my-woodshed', owner: 'in-image',
    prompt: 'Say hello, then stop.', options: { agent: 'claude', model: '', effort: '', permissionMode: 'auto' },
  });
  const overrides = sessionOverrides(started.at(-1));
  // The console names the repo when the image has no checkout of its own (fleet.mjs, clonedAtStart): this one's is
  // the made-up repo either way.
  if (!overrides.some((o) => o.name === 'PROJECT_REPO')) overrides.push({ name: 'PROJECT_REPO', value: REPO });
  return { fleet, session, overrides };
}

function serve(fleet) {
  const handle = createSessionApi({
    fleet,
    tokens: { token: async () => ({ token: 'in-image-no-github-token', expiresAt: Date.now() + 3_600_000 }) },
    userSettings: {
      claudeToken: async () => 'in-image-dummy-token',
      codexAuth: async () => null,
      ownFiles: async () => ({}),
      gitIdentity: () => ({ name: null, email: null }),
      terminal: () => 'tmux',
    },
  });
  const server = http.createServer((req, res) => { handle(req, res); });
  return new Promise((resolve) => server.listen(PORT, '0.0.0.0', () => resolve(server)));
}

// The scratch remote for one case: main, the session's branch with one pushed commit, and what its stop left.
function scratchRemote(base, { sessionId, branch, kase }) {
  const remote = path.join(base, 'remote.git');
  fs.rmSync(remote, { recursive: true, force: true });
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  git(WOODSHED, 'push', '-q', remote, 'origin/main:refs/heads/main');
  const work = path.join(base, 'author');
  fs.rmSync(work, { recursive: true, force: true });
  git(base, 'clone', '-q', remote, work);
  const commit = (file) => {
    fs.writeFileSync(path.join(work, file), `${file}\n`);
    git(work, 'add', file);
    git(work, '-c', 'user.name=in-image', '-c', 'user.email=in-image@example.com', 'commit', '-q', '-m', file);
  };
  git(work, 'checkout', '-q', '-b', branch);
  commit('pushed.txt');
  git(work, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`, ...(kase === 'pr' ? [`HEAD:refs/pull/${PR_NUMBER}/head`] : []));
  // GitHub deleting the branch once the pull request merged; a reopened one keeps it.
  if (kase !== 'reopened') git(remote, 'update-ref', '-d', `refs/heads/${branch}`);
  // The stop after the merge: statusd's checkpoint with `branch: false` pushes what the remote lacked to the ref.
  if (kase !== 'no-ref') {
    commit('wip.txt');
    git(work, 'push', '-q', '--force', 'origin', `HEAD:refs/woodshed/checkpoints/${sessionId}`);
  }
  return git(remote, 'for-each-ref', '--format=%(refname)').split('\n');
}

async function runCase(kase, base) {
  const { fleet, session, overrides } = await sessionEnv(kase);
  const branch = kase === 'pr' ? PR_BRANCH : session.branch;
  const refs = scratchRemote(base, { sessionId: session.id, branch, kase });
  console.log(`\n=== ${kase} (session ${session.id}, branch ${branch})\n--- the scratch remote's refs\n${refs.join('\n')}`);
  const server = await serve(fleet);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-in-image-'));
  const envFile = path.join(dir, 'task.env');
  const taskEnv = {
    ...taskDefinitionEnv({ port: PORT }),
    WOODSHED_CONSOLE_URL: `http://${HOST}:${PORT}`,
    // The project repo's GitHub URL, as useProjectRepo clones it, is the scratch remote.
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.git://${HOST}:${GIT_PORT}/remote.git.insteadOf`,
    GIT_CONFIG_VALUE_0: `https://github.com/${REPO}.git`,
  };
  const lines = [...Object.entries(taskEnv).map(([k, v]) => `${k}=${v}`), ...overrides.map((o) => `${o.name}=${o.value}`)];
  fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
  try {
    docker('rm', '-f', CONTAINER);
    docker('create', '--init', '--name', CONTAINER, '--add-host', 'host.docker.internal:host-gateway', '--env-file', envFile, IMAGE, 'session');
    docker('cp', `${path.join(WOODSHED, 'session')}/.`, `${CONTAINER}:/opt/woodshed/session/`);
    docker('cp', `${path.join(WOODSHED, 'shared')}/.`, `${CONTAINER}:/opt/woodshed/shared/`);
    if (kase === 'pr') {
      // /usr/local/sbin is ahead of the image's /usr/local/bin on the session's PATH.
      const standIn = path.join(dir, 'gh');
      fs.writeFileSync(standIn, STAND_IN_GH, { mode: 0o755 });
      docker('cp', standIn, `${CONTAINER}:/usr/local/sbin/gh`);
    }
    docker('start', CONTAINER);
    const until = Date.now() + START_WAIT_MS;
    let log = '';
    while (Date.now() < until && !/Claude started|ERROR/.test(log)) {
      if (docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() !== 'true') break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      log = execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    }
    log = execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    console.log(`--- container log\n${log}`);
    const running = docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() === 'true';
    const checkout = running
      // The clone useProjectRepo made: its origin, with the insteadOf, is the scratch remote.
      ? docker('exec', CONTAINER, 'bash', '-c', `for d in /work/*/; do git -C "$d" remote get-url origin 2>/dev/null | grep -q /remote.git && cd "$d"; done; echo "branch: $(git branch --show-current)"; echo "files: $(ls pushed.txt wip.txt 2>/dev/null | tr '\\n' ' ')"`).trim()
      : 'the container exited';
    console.log(`--- the checkout\n${checkout}`);
    const want = EXPECT[kase];
    const passed = want.line.test(log) && !/ERROR/.test(log)
      && checkout.includes(`branch: ${branch}`)
      && want.files.every((f) => checkout.includes(f)) && (want.absent ?? []).every((f) => !checkout.includes(f));
    console.log(`--- ${kase}: ${passed ? 'PASSED' : 'FAILED'}`);
    return passed;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
    docker('rm', '-f', CONTAINER);
  }
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-in-image-remote-'));
const daemon = spawn('git', ['daemon', '--export-all', '--reuseaddr', `--base-path=${base}`, `--port=${GIT_PORT}`, '--listen=0.0.0.0', base], { stdio: 'inherit' });
await new Promise((resolve) => setTimeout(resolve, 1000));
const results = {};
try {
  for (const kase of picked.length ? picked : CASES) results[kase] = await runCase(kase, base);
} finally {
  daemon.kill();
  fs.rmSync(base, { recursive: true, force: true });
}
const passed = Object.values(results).every(Boolean);
console.log(`\n${passed ? 'PASSED' : 'FAILED'}: ${Object.entries(results).map(([k, ok]) => `${k} ${ok ? 'passed' : 'failed'}`).join(', ')}`);
process.exitCode = passed ? 0 : 1;
