// Sessions as Fargate tasks, through the `aws` CLI. The task definition holds
// the image, the shared services' addresses and the shared secrets; a run
// passes only what is per session. It holds no database password: every session
// gets its databases from the console's session API at start. A run includes the session's own statusd and
// ttyd tokens, which anyone who can describe the task can read: they are safe
// only because the sessions' security group admits the base box alone.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { SERVICE_VARIABLE } from '../../shared/project.mjs';
import { isSessionVariable } from '../../shared/reservedNames.mjs';

const execFileAsync = promisify(execFile);

// Everything else a session needs comes from the task definition.
// Never a person's own secret: anyone who can describe a task reads these. A private session fetches those at start.
const PER_SESSION_ENV = [
  'SESSION_ID', 'SESSION_TOKEN', 'TERMINAL_TOKEN', 'STARTED_BY', 'SESSION_URL', 'ISSUE', 'PR', 'BRANCH', 'PROMPT',
  'SESSION_KIND', 'AGENT', 'MODEL', 'EFFORT', 'PERMISSION_MODE', 'RESUME_SESSION', 'ATTACHMENTS', 'REVIEW_ONLY', 'SESSION_MODE', 'ASKED_BY', 'QA_BASE', 'REVIEW_BASE', 'REVIEW_AUTHOR', 'REVIEW_AGENTS', 'REVIEW_MODELS', 'REVIEW_CODEX_AUTH', 'REVIEW_CODEX_ACCOUNT', 'REVIEW_OPENCODE_PROVIDER', 'PROJECT_REPO',
  'SESSION_APP_DOMAIN',
  // A review's own knobs (session/review.sh), from the installation's session env: how long Codex, Grok Build and
  // OpenCode may take, and Grok Build's and OpenCode's homes for a review. Numbers and paths, never a credential: the
  // author's sign-in stays in the console (reviewAgentProxy.mjs).
  'REVIEW_CODEX_MINUTES', 'REVIEW_AGENT_MINUTES', 'REVIEW_GROK_HOME', 'REVIEW_OPENCODE_HOME',
  // The tag that asks for the repo's review, for a coding session's rules (console/defaultReview.mjs).
  'WOODSHED_REVIEW_TAG',
  // A private session whose agent's terminal comes from its person's Herdr, as a child of theirs (cli/hc.mjs).
  'WOODSHED_HERDR_PARENT',
  // A private session's token for starting sessions of its person's (console/sessionStarts.mjs): of the session's
  // run, like SESSION_TOKEN, and dead once it stops.
  'WOODSHED_START_TOKEN',
  // MCP servers and production access (console/mcpServers.mjs): the servers it has, whether it may be tainted, is, and its egress proxy.
  'WOODSHED_PROD_MCP', 'WOODSHED_MCP_SERVERS', 'WOODSHED_TAINTED', 'WOODSHED_LOCKED', 'WOODSHED_LOCK_LEVEL', 'WOODSHED_LOCK_AFTER_SETUP', 'WOODSHED_EGRESS_PROXY',
];
const CONTAINER = 'session';
const IP_WAIT_MS = 90_000;
const IP_POLL_MS = 3_000;
const STARTED_BY_PREFIX = 'started-by:';
const endpointOf = (taskArn, host, guarded = false) => ({ ref: taskArn, host, termPort: 7681, statusPort: 7682, shellPort: 7684, ...(guarded ? { guarded: true } : {}) });

/** @returns {string|null}  the subnet a task's network interface is in */
export function taskSubnet(task) {
  const details = task?.attachments?.find((a) => a.type === 'ElasticNetworkInterface')?.details ?? [];
  return details.find((d) => d.name === 'subnetId')?.value ?? null;
}
// ECS caps a run's overrides at 8192 characters; the prompt, a comment's text, is the only part that can grow.
const MAX_PROMPT_CHARS = 6000;
const TRUNCATED_NOTE = '\n\n[Cut short to fit the task. Read the whole comment on the issue or PR.]';

/**
 * execFile's own message starts with the whole command line, which holds the session's tokens in
 * `--overrides` and pushes AWS's reason past the first line the fleet keeps.
 * @param {string[]} args
 * @param {Error & {stderr?: string}} err
 * @returns {Error & {stderr: string}}  `aws <service> <action> failed: <AWS's message>`, stderr kept for callers
 */
export function cliError(args, err) {
  const stderr = String(err.stderr ?? '').trim();
  // An empty stderr means aws never ran (ENOENT and the like); the code says why without the command line.
  const quiet = err.killed ? `no answer within ${CLI_TIMEOUT_MS / 1000} s` : `could not run the aws CLI (${err.code ?? 'no output'})`;
  const reason = stderr.split('\n').filter(Boolean).pop() ?? quiet;
  return Object.assign(new Error(`aws ${args[0]} ${args[1]} failed: ${reason.replace(/^aws: \[ERROR\]: /, '')}`), { stderr });
}

// Every CLI call shares MAX_CLI_PROCESSES slots, so one that hangs must give its slot back. The longest
// call is the webhook queue's 20-second long-poll.
const CLI_TIMEOUT_MS = 60_000;
// The most tasks one `ecs describe-tasks` takes.
const DESCRIBE_LIMIT = 100;

// Whether a task still runs, and when Fargate began pulling its image: the end of the wait for AWS on a starting
// session's checklist. A task ECS no longer knows is not running.
function taskStateOf(task) {
  const alive = Boolean(task) && task.lastStatus !== 'STOPPED' && task.desiredStatus !== 'STOPPED';
  const pullStartedAt = task?.pullStartedAt ? new Date(task.pullStartedAt).toISOString() : null;
  return { alive, pullStartedAt };
}

/** @param {string[]} args */
export async function awsCli(args) {
  await cliSlot();
  try {
    const { stdout } = await execFileAsync('aws', [...args, '--output', 'json'], { maxBuffer: 8 * 1024 * 1024, timeout: CLI_TIMEOUT_MS });
    return stdout.trim() ? JSON.parse(stdout) : null;
  } catch (err) {
    if (err instanceof SyntaxError) throw err;
    throw cliError(args, err);
  } finally {
    releaseCliSlot();
  }
}

// One CLI process peaks at about 75 MB and the console's container has 512 MB: seven at once got the
// console OOM-killed. The webhook long-poll holds one slot for up to 20 seconds, so this leaves two.
export const MAX_CLI_PROCESSES = 3;
let cliRunning = 0;
const cliWaiting = [];

function cliSlot() {
  if (cliRunning < MAX_CLI_PROCESSES) {
    cliRunning += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => cliWaiting.push(resolve));
}

// A waiting call takes the slot over, so the count only drops when nobody is waiting.
function releaseCliSlot() {
  const next = cliWaiting.shift();
  if (next) next();
  else cliRunning -= 1;
}

/**
 * @param {object} task  one entry of `aws ecs describe-tasks`
 * @returns {string|null}  the task's private IP, once its network interface is attached
 */
export function taskPrivateIp(task) {
  const details = task?.attachments?.find((a) => a.type === 'ElasticNetworkInterface')?.details ?? [];
  return details.find((d) => d.name === 'privateIPv4Address')?.value ?? null;
}

/**
 * @param {Record<string, string>} env
 * @returns {{name: string, value: string}[]}  only the per-session keys, the prompt cut to fit
 */
export function sessionOverrides(env) {
  const services = serviceOverrides(env);
  // The services' URLs share the cap with the prompt, which gives way: a session is no use without them.
  const promptChars = MAX_PROMPT_CHARS - JSON.stringify(services).length;
  const own = PER_SESSION_ENV.filter((key) => env[key] !== undefined).map((name) => {
    const value = String(env[name]);
    if (name !== 'PROMPT' || value.length <= promptChars) return { name, value };
    return { name, value: value.slice(0, promptChars) + TRUNCATED_NOTE };
  });
  return [...own, ...services];
}

// The project file's services the base box runs (services.mjs), which the console adds to a session's env at start:
// WOODSHED_SERVICES and each variable it lists that the env sets, which replace the task definition's. One it lists
// and does not set is Terraform's shared_services', whose URL the task definition holds. Only a service's variable,
// never one of Woodshed's own.
function serviceOverrides(env) {
  if (env.WOODSHED_SERVICES === undefined) return [];
  const names = String(env.WOODSHED_SERVICES).split(/\s+/).filter(Boolean);
  for (const name of names) {
    if (!SERVICE_VARIABLE.test(name) || isSessionVariable(name)) throw new Error(`WOODSHED_SERVICES names ${name}, which is not a service's variable`);
  }
  return [{ name: 'WOODSHED_SERVICES', value: names.join(' ') }, ...names.filter((name) => env[name] !== undefined).map((name) => ({ name, value: String(env[name]) }))];
}

/**
 * @param {{cluster: string, taskDefinition: string, subnets: string[], securityGroup: string,
 *          logGroup: string, guarded?: {subnets: string[], securityGroup: string}|null,
 *          aws?: typeof awsCli, sleep?: (ms: number) => Promise<void>}} opts
 *   `guarded` is Terraform's network for sessions that may use production or be locked down by choice
 *   (providers/aws/README.md, "Production access", "Locking sessions down"): subnets with no route out and a security
 *   group whose only way out is the console's egress proxy. A Fargate task's security groups cannot change once it
 *   runs, so such a session starts there, before it is tainted or locked, and the proxy holds the level. Without it no
 *   session can be locked down.
 */
export function ecsLauncher({ cluster, taskDefinition, subnets, securityGroup, logGroup, guarded = null, aws = awsCli, sleep }) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const guardedSubnets = new Set(guarded?.subnets ?? []);

  async function describe(taskArn) {
    const out = await aws(['ecs', 'describe-tasks', '--cluster', cluster, '--tasks', taskArn]);
    return out?.tasks?.[0] ?? null;
  }

  // ECS forgets a stopped task after about an hour, and stopping it then fails; the fleet expects stop not to throw for a task that is gone.
  async function stopTask(taskArn, reason) {
    try {
      await aws(['ecs', 'stop-task', '--cluster', cluster, '--task', taskArn, '--reason', reason]);
    } catch (err) {
      if (!/task was not found/i.test(`${err?.stderr ?? ''} ${err?.message ?? ''}`)) throw err;
      console.log('launcher: task already gone', { taskArn });
    }
  }

  return {
    kind: 'ecs',
    // Its sessions that may use production reach the internet only through the console's egress proxy, from the start.
    guardsEgress: Boolean(guarded),
    // The levels a session can be locked down to by choice (console/lockdown.mjs): all of them on the guarded network. Only
    // a session that started there can be locked, since a running task's security groups cannot change: the fleet asks
    // for the network at the start of one that has a lockdown to come, and a running session started elsewhere cannot be
    // locked (lockdownAtStartOnly, which the page reads to offer Lock down only on one that started guarded).
    lockdownLevels: guarded ? ['limited', 'sealed'] : [],
    lockdownAtStartOnly: true,

    // A task's ARN is only known once it runs; until then it is found by the session id it was started with.
    refFor(sessionId) {
      return `${STARTED_BY_PREFIX}${sessionId}`;
    },

    async start(sessionId, env) {
      // A session that may use production, one locked down already, and one that asked for a lockdown at New session (or
      // whose repo requires one) all start on the guarded network.
      const locked = env.WOODSHED_LOCKED === '1' || Boolean(env.WOODSHED_LOCK_AFTER_SETUP);
      const production = env.WOODSHED_PROD_MCP === '1' || env.WOODSHED_TAINTED === '1' || locked;
      // A tainted or locked session starts nowhere but the guarded network: there is no other way to hold it to the lockdown.
      if ((env.WOODSHED_TAINTED === '1' || locked) && !guarded) throw new Error(`this session ${env.WOODSHED_TAINTED === '1' ? 'has seen production data' : 'is locked down or asked to be'}, and the console has no guarded network to start it on (Terraform's session_lockdown or prod_mcp)`);
      const onGuarded = production && Boolean(guarded);
      const network = onGuarded
        ? { awsvpcConfiguration: { subnets: guarded.subnets, securityGroups: [guarded.securityGroup], assignPublicIp: 'DISABLED' } }
        : { awsvpcConfiguration: { subnets, securityGroups: [securityGroup], assignPublicIp: 'ENABLED' } };
      const overrides = { containerOverrides: [{ name: CONTAINER, environment: sessionOverrides(env) }] };
      const out = await aws([
        'ecs', 'run-task', '--cluster', cluster, '--task-definition', taskDefinition, '--launch-type', 'FARGATE',
        '--started-by', sessionId, '--network-configuration', JSON.stringify(network), '--overrides', JSON.stringify(overrides),
        // The task definition's `project` tag, so the bill shows a session's Fargate time under Woodshed.
        '--propagate-tags', 'TASK_DEFINITION',
      ]);
      const taskArn = out?.tasks?.[0]?.taskArn;
      if (!taskArn) throw new Error(`run-task started nothing: ${out?.failures?.[0]?.reason ?? 'no reason given'}`);
      console.log('launcher: task started', { sessionId, taskArn, private: env.SESSION_KIND === 'private', guarded: onGuarded });

      // Once run-task succeeds, any failure here must stop the task: the session is marked failed and nothing else would.
      try {
        for (let waited = 0; waited < IP_WAIT_MS; waited += IP_POLL_MS) {
          const task = await describe(taskArn);
          const host = taskPrivateIp(task);
          if (host) return endpointOf(taskArn, host, onGuarded);
          if (task?.lastStatus === 'STOPPED') throw new Error(`task stopped before it had an address: ${task.stoppedReason ?? 'no reason given'}`);
          await wait(IP_POLL_MS);
        }
        throw new Error('task got no network address in time');
      } catch (err) {
        console.log('launcher: start failed, stopping the task', { sessionId, taskArn, error: err.message });
        await stopTask(taskArn, 'start failed in the Woodshed console');
        throw err;
      }
    },

    // A start this console lost, e.g. restarted while it waited for the task's address: the task it began, found by
    // the session id it was started with, once it has an address. Null while none runs or it has no address yet.
    async find(sessionId) {
      const taskArn = (await aws(['ecs', 'list-tasks', '--cluster', cluster, '--started-by', sessionId]))?.taskArns?.[0];
      if (!taskArn) return null;
      const task = await describe(taskArn);
      const host = taskPrivateIp(task);
      return host ? endpointOf(taskArn, host, guardedSubnets.has(taskSubnet(task))) : null;
    },

    /**
     * A running session's lockdown, which on AWS is already in place or never can be: only a task on the guarded
     * network, checked by its subnet as ECS describes it, reaches nothing but the console. The egress proxy then holds
     * it to the tainted rules from the moment the fleet starts locking it (fleet.isLocked).
     * @returns {Promise<{locked: true}>}
     */
    async lockDown(taskArn) {
      if (!guarded) throw new Error('this console has no guarded network for sessions (Terraform\'s session_lockdown or prod_mcp)');
      const subnet = taskSubnet(await describe(taskArn));
      if (!guardedSubnets.has(subnet)) throw new Error(`the session runs outside the guarded network (subnet ${subnet ?? 'unknown'}), which a running task cannot be moved to: start a new session with a lockdown chosen at New session, which starts there`);
      return { locked: true };
    },

    async isAlive(taskArn) {
      return (await this.taskState(taskArn)).alive;
    },

    async taskState(taskArn) {
      return taskStateOf(await describe(taskArn));
    },

    // taskState for many tasks in one describe per 100, as the fleet's tick asks for each running session's.
    async taskStates(taskArns) {
      const states = new Map();
      for (let i = 0; i < taskArns.length; i += DESCRIBE_LIMIT) {
        const out = await aws(['ecs', 'describe-tasks', '--cluster', cluster, '--tasks', ...taskArns.slice(i, i + DESCRIBE_LIMIT)]);
        for (const task of out?.tasks ?? []) states.set(task.taskArn, taskStateOf(task));
      }
      for (const taskArn of taskArns) if (!states.has(taskArn)) states.set(taskArn, taskStateOf(null));
      return states;
    },

    async logTail(taskArn, lines = 30) {
      const task = await describe(taskArn).catch(() => null);
      const stream = `session/${CONTAINER}/${taskArn.split('/').pop()}`;
      const events = await aws([
        'logs', 'get-log-events', '--log-group-name', logGroup, '--log-stream-name', stream, '--limit', String(lines), '--no-start-from-head',
      ]).catch(() => null);
      const text = (events?.events ?? []).map((e) => e.message.trimEnd()).join('\n');
      // A task that never ran has no logs; its stop reason (a pull or secrets error) is the line that explains it. The
      // exit code tells a crash (1) from an out-of-memory kill (137) when the session logged no ERROR.
      const container = task?.containers?.find((c) => c.name === CONTAINER) ?? task?.containers?.[0];
      const exit = typeof container?.exitCode === 'number' ? `exit code ${container.exitCode}` : null;
      const stopped = task?.stoppedReason ? [task.stoppedReason, [exit, container?.reason].filter(Boolean).join(', ')].filter(Boolean).join(': ') : null;
      return [text, stopped].filter(Boolean).join('\n');
    },

    async stop(ref) {
      if (!ref) return;
      const taskArns = ref.startsWith(STARTED_BY_PREFIX)
        ? ((await aws(['ecs', 'list-tasks', '--cluster', cluster, '--started-by', ref.slice(STARTED_BY_PREFIX.length)]))?.taskArns ?? [])
        : [ref];
      for (const taskArn of taskArns) await stopTask(taskArn, 'stopped by the Woodshed console');
    },
  };
}
