// `woodshed-session` (session/bin/woodshed-session): Claude in a My Woodshed session hands a piece of work to a new
// session of the same person's, and follows how the ones it started are doing, through the console's session API
// (console/sessionStarts.mjs). It reads the session's start token from the file the entrypoint wrote (keepStartToken),
// which nothing's environment holds.
//
//   woodshed-session new [--separate] [--branch B] [--repo R] [--name N] [--agent claude|codex|grok|opencode|antigravity] [--model M] [--effort E]
//                        (--prompt-file F | "prompt" | - for stdin)
//   woodshed-session list [--all] [--json]
//   woodshed-session get <id> [--json]
//   woodshed-session send <id> ("message" | --prompt-file F | -) [--wait]
//   woodshed-session reply ("message" | --prompt-file F | -) [--wait]
//   woodshed-session reply --inbox ("message" | --prompt-file F | -) [--question]
//   woodshed-session wait <id> [--reply]
//   woodshed-session read <id> [--last N] [--since <time>]
//   woodshed-session stop <id> | resume <id>
//   woodshed-session rename [<id>] "<name>"
//   woodshed-session show <id> [--beside | --below | --replace] [--tab chat|tui|terminal|review]
//   woodshed-session agent new [--agent claude|codex] [--model M] [--effort E] ("prompt" | --prompt-file F | -) [--wait]
//   woodshed-session agent list | send <agent-N> "<message>" [--wait] | read <agent-N> [--last N] | stop <agent-N>
//   woodshed-session image [--wait [--timeout M]] [--json]
//   woodshed-session todo add "<title>" [--link <url>]... [--for <login>] [--notes "..."]
//   woodshed-session todo list [--json]
//   woodshed-session todo show <id> | edit <id> [--title T] [--notes N] [--project P]
//   woodshed-session todo step <id> add "<text>" | done <n> | open <n> | remove <n>
//   woodshed-session todo link <id> <url> | unlink <id> <url> | hand-over <id> <login> [--note N]
//   woodshed-session todo done <id> [--when-merged] | reopen <id> | remove <id>
//   woodshed-session todo start <id> ["prompt" | --prompt-file F] [--separate] [--name N] [--repo R] [--agent A] [--model M] [--effort E]
//
// `todo` is the person's todos (console/todos/store.mjs), through the same start token: one added here is their own (or
// another member's with --for), and says it came from this session, or from the person's orchestrator when this is it.
// The rest do what the Todos drawer does to one of the person's own todos, as them.
// Both need the person's Todos switch on My settings on, and --for that member's.
//
// `image` is any session's, not only a My Woodshed one's: it asks the session API's GET /image-builds with the session's
// own SESSION_TOKEN (console/sessionApi.mjs) about the image builds of its own repo, where the console's program
// builds the session images.

import fs from 'node:fs';
import { createRequire } from 'node:module';

import { isMain } from '../shared/isMain.mjs';

const { AGENT_IDS } = createRequire(import.meta.url)('../shared/agents.cjs');

export const START_TOKEN_FILE = '/tmp/woodshed-start-token';
const REQUEST_MS = 30_000;
// The console answers a wait within 4 minutes (sessionStarts.mjs, WAIT_MS): a little past that.
const WAIT_REQUEST_MS = 5 * 60_000;
const AGENT_POLL_MS = 3000;
const AGENT_NO_REPLY_MS = 90_000;
const ID_RE = /^[0-9a-f]{8}$/;
// The tabs `show` opens a session on (console/pageLayout.mjs, TABS).
const SHOW_TABS = ['chat', 'tui', 'terminal', 'review'];
// The commit the image's checkout was built from (session/Dockerfile), handed to the console to tell which build this is.
export const BUILD_SHA_FILE = '/work/build-sha';
// `image --wait` asks again this often, and gives up after --timeout minutes (this by default, at most IMAGE_WAIT_MAX_MIN).
const IMAGE_POLL_MS = 20_000;
const IMAGE_WAIT_DEFAULT_MIN = 30;
const IMAGE_WAIT_MAX_MIN = 120;
const BUILD_STATES = new Set(['queued', 'building', 'pushed', 'failed']);

export const USAGE = `Usage: woodshed-session <command>

Hand a piece of work to a new session of your person's, with its own branch, and follow the ones this session started.

Commands:
  new [options] (--prompt-file <file> | "<prompt>" | -)
                         start it. The prompt is all the new session knows: say what to do, the context and the files
                         it needs, and what done looks like. - reads it from stdin
      --branch <branch>  work on this branch, or a pull request or issue: 123, pr 123 (default: a new branch)
      --repo <project>   another of the console's repos, by its project name (default: this session's)
      --name <name>      its name on the console (default: named from the prompt)
      --separate         work of its own, not a piece of this session's: at the top of the rail, and not in list
      --agent claude|codex|grok|opencode|antigravity, --model <model>, --effort <effort>
                         (Grok Build and OpenCode only once your person saved their sign-in for it on My settings)
  list                   the sessions this session started, with their state, branch, pull request and link
      --all              every private session of your person's, whoever started it
  get <id>               one of them
  send <id> ("<message>" | --prompt-file <file> | -)
                         type a message into another private session of your person's, at its prompt: held while it
                         works, waits in line or is paused. It sees who sent it and how to answer
      --wait             then wait for it to work on it, and print what it said
  reply ("<message>" | --prompt-file <file> | -) [--wait]
                         the same, to the session that started this one; for a session your person started
                         themselves, to their orchestrator while they have it on (held for one that has not run yet,
                         which a --question starts)
      --inbox            (reply) to the agent outside Woodshed that started this session or wrote to it: kept until
                         that agent reads it. What it answers comes typed in here
      --question         (send or reply) it asks something and waits for the answer: the console shows this session
                         as asking its person until it is sent a message or works again
  wait <id> [--reply]    until it is done, needs its person, or stopped (--reply: until it has worked on what was sent)
  read <id> [--last <n>] [--since <time>]
                         what it was asked and said, newest last (default the last 10)
  stop <id>, resume <id> as Stop and Resume on the console
  rename [<id>] "<name>" rename this session on the console, or another of your person's
  show <id>              open a session of your person's beside this one on their open console page, as a tile, when
                         they ask to see something next to this session (a review, a session this one started). Exit 1
                         when no page showed it
      --beside, --below, --replace
                         where, from this session's tile (default --beside)
      --tab chat|tui|terminal|review
                         the tab it opens on (default the one the person picked on My settings)
  agent new ("<prompt>" | --prompt-file <file> | -) [--agent claude|codex] [--model <model>] [--effort <effort>] [--wait]
                         a helper beside this session's own agent, in this session and checkout: for a side task of
                         this same work (look into something, review, write the tests). --wait prints what it said
  agent list             the agents beside this one, with their state
  agent send <agent-N> "<message>" [--wait], agent read <agent-N> [--last <n>], agent stop <agent-N>
  image                  this repo's session image builds: the image this session runs, the newest build and its state
                         (queued, building, pushed, failed), and whether a newer image is wanted. Any session can ask,
                         where the console builds its session images
      --wait             wait until the newest build is pushed or failed, and no newer one is still wanted, rather
                         than start sessions that fail on an old image (exit 0 pushed, 1 failed or still not done)
      --timeout <min>    how long --wait waits (default ${IMAGE_WAIT_DEFAULT_MIN}, at most ${IMAGE_WAIT_MAX_MIN})
  todo add "<title>"     add a todo for your person: a follow-up they asked to be reminded of, or one this work
                         leaves for later. It says it came from this session
      --link <url>       a link it is about: an issue, a pull request, a Slack thread (repeat it for more)
      --for <login>      another member's todo instead
      --notes "<text>"   more than the title
  todo list              your person's open and recently done todos
  todo show <id>         one todo: its notes, steps, links and sessions
  todo edit <id>         change its --title, --notes or --project
  todo step <id> add "<text>" | done <n> | open <n> | remove <n>
                         its steps, numbered from 1 as todo show lists them
  todo link <id> <url>, todo unlink <id> <url>
  todo hand-over <id> <login> [--note "<text>"]
                         make it another member's own
  todo done <id>         mark it done, once this session did the work
      --when-merged      not now: once this session's pull request merges, the console ticks it (it ties the
                         todo to this session, as one started from it is)
  todo reopen <id>, todo remove <id>
  todo start <id> ["prompt" | --prompt-file F]
                         start a session on it, as new does (--separate, --name, --repo, --agent, --model, --effort),
                         linked to the todo. Its prompt is the todo's title and notes, or what you give in their
                         place (put what the notes say in it if it matters), then the open steps and the links
  --json                 print the console's answer as JSON`;

class Refused extends Error {}

/** @returns {{command: string|null, args: string[], flags: object}} */
export function parseArgs(argv) {
  const [command = null, ...words] = argv;
  const flags = { json: false };
  const args = [];
  const takes = new Set(['--branch', '--repo', '--name', '--agent', '--model', '--effort', '--prompt-file', '--last', '--since', '--timeout', '--tab', '--for', '--notes', '--title', '--project', '--note']);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '--') {
      args.push(...words.slice(i + 1));
      break;
    }
    if (word === '--json') flags.json = true;
    else if (word === '--help' || word === '-h') flags.help = true;
    else if (word === '--wait') flags.wait = true;
    else if (word === '--reply') flags.reply = true;
    else if (word === '--all') flags.all = true;
    else if (word === '--separate') flags.separate = true;
    else if (word === '--question') flags.question = true;
    else if (word === '--inbox') flags.inbox = true;
    else if (word === '--when-merged') flags.whenMerged = true;
    else if (word === '--link') {
      if (i + 1 >= words.length) throw new Refused('--link needs a value');
      flags.links = [...(flags.links ?? []), words[++i]];
    }
    else if (word === '--beside' || word === '--below' || word === '--replace') {
      if (flags.where && flags.where !== word.slice(2)) throw new Refused('give one of --beside, --below and --replace');
      flags.where = word.slice(2);
    }
    else if (takes.has(word)) {
      if (i + 1 >= words.length) throw new Refused(`${word} needs a value`);
      flags[word.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = words[++i];
    } else if (word.startsWith('--')) throw new Refused(`unknown option ${word}`);
    else args.push(word);
  }
  return { command, args, flags };
}

/** @returns {string[]}  the lines `list` and `get` print for one session */
export function describe(s) {
  // Out of memory or not answering says that, over whatever its agent last showed (console/memoryNotice.mjs).
  // A finished turn that asked a question, or still runs a job in the background, is not done (the console's own words).
  const waits = s.status === 'running' && s.state === 'done' ? (s.asks ? 'asked a question' : s.shells > 0 ? 'waiting on a job' : null) : null;
  const word = s.memory?.word || waits || (s.status === 'running' ? s.state : null);
  const state = word ? `${s.status}, ${word}` : s.status;
  const lines = [`${s.id}  ${state}  ${s.title ?? ''}`.trimEnd(), `  ${s.url}`];
  const facts = [s.branch ? `branch ${s.branch}` : null, s.prUrl ? `PR ${s.prUrl}` : null, s.agent && s.agent !== 'claude' ? s.agent : null].filter(Boolean);
  if (facts.length) lines.push(`  ${facts.join(', ')}`);
  if (s.error || s.stopReason) lines.push(`  ${s.error ? 'failed' : 'stopped'}: ${s.error ?? s.stopReason}`);
  if (waits === 'asked a question' && s.question) lines.push(`  asked: ${s.question}`);
  if (waits === 'waiting on a job' && s.jobs?.length) lines.push(`  running: ${s.jobs.join('; ')}`);
  if (s.lastMessage) lines.push(`  last: ${s.lastMessage.split('\n')[0].slice(0, 200)}`);
  if (s.tainted) lines.push('  has seen production data: what it says stays on the console');
  lines.push(...memoryLines(s.memory));
  return lines;
}

// What a teammate typed is never a terminal's control: no escape sequence, newline or direction mark reaches it.
// eslint-disable-next-line no-control-regex
const UNPRINTABLE_RE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const plain = (text, most = 500) => String(text ?? '').replace(UNPRINTABLE_RE, ' ').slice(0, most);

const TODO_SUBS = ['show', 'edit', 'step', 'link', 'unlink', 'hand-over', 'done', 'reopen', 'remove', 'start'];
const TODO_ID_RE = /^[0-9a-f]{8}$/;
const todoLine = (t) => `${plain(t.id, 8)}  ${plain(t.title, 300)}`;

/** @returns {string[]}  what `todo show` prints of one todo: its list lines, then its notes and numbered steps */
export function todoDetail(t) {
  const lines = todoLines(t);
  if (t.project) lines.splice(1, 0, `  project: ${plain(t.project, 100)}`);
  if (t.notes) lines.push('  notes:', ...String(t.notes).split('\n').slice(0, 40).map((l) => `    ${plain(l, 500)}`));
  (t.steps ?? []).forEach((st, i) => lines.push(`  ${i + 1}. [${st.done ? 'x' : ' '}] ${plain(st.text, 500)}`));
  return lines;
}

/** @returns {string[]}  the lines `todo list` prints for one todo, with no control character of what was typed */
export function todoLines(t) {
  const lines = [`${plain(t.id, 8)}  ${t.doneAt ? 'done' : 'open'}  @${plain(t.owner, 39)}  ${plain(t.title, 300)}`];
  for (const link of t.links ?? []) lines.push(`  ${plain(link.url, 1000)}`);
  if (t.sessions?.length) lines.push(`  sessions: ${plain(t.sessions.join(', '), 300)}`);
  return lines;
}

/**
 * Out of memory, near it, or not answering, as the console says it (console/memoryNotice.mjs): what happened, then what
 * to do, for the agent that follows this session to tell its person.
 * @returns {string[]}
 */
export function memoryLines(memory) {
  if (!memory?.said) return [];
  const when = typeof memory.at === 'string' ? ` (since ${memory.at.slice(11, 16)} UTC)` : '';
  return [`  ${memory.said}${when}`, ...(memory.next ? [`  next: ${memory.next}`] : [])];
}

/**
 * @param {{argv: string[], env: object, fetch?: typeof fetch, readFile?: (path: string) => string, stdin?: () => Promise<string>,
 *          stdout: {write: (t: string) => void}, stderr: {write: (t: string) => void}, tokenFile?: string}} io
 * @returns {Promise<number>}  the exit code: 0 done, 1 failed or refused, 2 usage
 */
export async function run({ argv, env, fetch: fetchFn = fetch, readFile = (p) => fs.readFileSync(p, 'utf8'), stdin = readStdin, stdout, stderr, tokenFile = env.WOODSHED_START_TOKEN_FILE || START_TOKEN_FILE, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now, buildShaFile = BUILD_SHA_FILE }) {
  const say = (text) => stdout.write(`${text}\n`);
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    stderr.write(`woodshed-session: ${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  const { command, args, flags } = parsed;
  if (!command || command === 'help' || command === '--help' || command === '-h' || flags.help) {
    say(USAGE);
    return command || flags.help ? 0 : 2;
  }
  if (!['new', 'list', 'get', 'send', 'reply', 'wait', 'read', 'stop', 'resume', 'rename', 'show', 'agent', 'image', 'todo'].includes(command)) {
    stderr.write(`woodshed-session: unknown command ${command}\n\n${USAGE}\n`);
    return 2;
  }
  if (command === 'image') {
    try {
      return await imageCommand({ args, flags, env, fetchFn, readFile, say, sleep, now, buildShaFile });
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      stderr.write(`woodshed-session: ${err.message}\n`);
      return 1;
    }
  }
  let token;
  try {
    token = readFile(tokenFile).trim();
  } catch {
    token = '';
  }
  if (!token) {
    stderr.write('woodshed-session: this session cannot start sessions: only a My Woodshed session can, and not one that has seen production data (or its image is from before woodshed-session)\n');
    return 1;
  }
  const origin = String(env.WOODSHED_CONSOLE_URL ?? '').replace(/\/+$/, '');
  if (!origin) {
    stderr.write('woodshed-session: WOODSHED_CONSOLE_URL is not set\n');
    return 1;
  }

  async function call(method, pathname, body, { timeoutMs = REQUEST_MS } = {}) {
    let res;
    try {
      res = await fetchFn(`${origin}${pathname}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Refused(`could not reach the console: ${err.cause?.message ?? err.message}`);
    }
    let answer = null;
    try {
      answer = await res.json();
    } catch {
      // Said by the status below.
    }
    if (res.status === 404 && !answer?.error) throw new Refused('the console answered 404: a console from before sessions could start sessions');
    if (res.status >= 400) throw new Refused(answer?.error ? String(answer.error) : `the console answered ${res.status}`);
    return answer ?? {};
  }

  async function words2text(words, missing) {
    let said;
    if (flags.promptFile) {
      if (words.length) throw new Refused('give it as --prompt-file or as words, not both');
      try {
        said = readFile(flags.promptFile);
      } catch (err) {
        throw new Refused(`could not read ${flags.promptFile}: ${err.code ?? err.message}`);
      }
    } else if (words.length === 1 && words[0] === '-') said = await stdin();
    else said = words.join(' ');
    if (!said.trim()) throw new Refused(missing);
    return said;
  }

  // ---- the person's todos (console/sessionStarts.mjs /todos) ----
  async function todoCommand([sub, ...rest]) {
    if (sub === 'list') {
      if (rest.length) throw new Refused('woodshed-session todo list takes no words');
      const { todos = [] } = await call('GET', '/todos');
      if (flags.json) return say(JSON.stringify({ todos })), 0;
      say(todos.length ? todos.map((t) => todoLines(t).join('\n')).join('\n') : 'Your person has no todos.');
      return 0;
    }
    if (sub === 'add') {
      const title = rest.join(' ').trim();
      if (!title) throw new Refused('give the todo\'s title: woodshed-session todo add "<title>" [--link <url>] [--for <login>]');
      if (flags.for !== undefined && !/^@?[A-Za-z0-9-]{1,39}$/.test(flags.for)) throw new Refused('--for is a GitHub login');
      const owner = flags.for !== undefined ? { owner: flags.for.replace(/^@/, '') } : {};
      const { todo } = await call('POST', '/todos', { title, ...owner, ...(flags.links ? { links: flags.links } : {}), ...(flags.notes ? { notes: flags.notes } : {}) });
      if (flags.json) return say(JSON.stringify({ todo })), 0;
      const whose = `@${todo.owner}'s todos`;
      say(`Added to ${plain(whose, 60)}: ${plain(todo.id, 8)}  ${plain(todo.title, 300)}`);
      return 0;
    }
    const [id, ...more] = rest;
    const usage = 'woodshed-session todo add | list | show | edit | step | link | unlink | hand-over | done | reopen | remove | start: woodshed-session --help says how';
    if (!TODO_SUBS.includes(sub)) throw new Refused(usage);
    if (!TODO_ID_RE.test(id ?? '')) throw new Refused(`give the todo's id, from todo list: woodshed-session todo ${sub} <id>`);
    const path = `/todos/${id}`;
    const said = (answer, line) => (flags.json ? say(JSON.stringify(answer)) : say(line), 0);
    const exactly = (n, form) => {
      if (more.length !== n) throw new Refused(`woodshed-session todo ${sub} ${form}`);
    };
    if (sub === 'show') {
      exactly(0, '<id>');
      const answer = await call('GET', path);
      return said(answer, todoDetail(answer.todo).join('\n'));
    }
    if (sub === 'edit') {
      exactly(0, '<id> [--title "<title>"] [--notes "<text>"] [--project <name>]');
      const patch = {
        ...(flags.title !== undefined ? { title: flags.title } : {}), ...(flags.notes !== undefined ? { notes: flags.notes } : {}),
        ...(flags.project !== undefined ? { project: flags.project || null } : {}),
      };
      if (!Object.keys(patch).length) throw new Refused('give --title, --notes or --project');
      const answer = await call('POST', path, patch);
      return said(answer, `Changed: ${todoLine(answer.todo)}`);
    }
    if (sub === 'step') {
      // One step at a time on the console (POST /todos/<id>/steps), never the whole list put back: a step the drawer
      // changed meanwhile is kept. A numbered step is sent with its text as read, which the console checks.
      const [verb, ...words] = more;
      let change;
      if (verb === 'add') {
        const textOf = words.join(' ').trim();
        if (!textOf) throw new Refused('woodshed-session todo step <id> add "<text>"');
        change = { add: textOf };
      } else if (['done', 'open', 'remove'].includes(verb)) {
        const { todo } = await call('GET', path);
        const n = Number(words[0]);
        if (words.length !== 1 || !Number.isInteger(n) || n < 1 || n > todo.steps.length) throw new Refused(`give the step's number, 1 to ${todo.steps.length}: woodshed-session todo step <id> ${verb} <n>`);
        change = { index: n - 1, text: todo.steps[n - 1].text, ...(verb === 'remove' ? { remove: true } : { done: verb === 'done' }) };
      } else throw new Refused('woodshed-session todo step <id> add "<text>" | done <n> | open <n> | remove <n>');
      const answer = await call('POST', `${path}/steps`, change);
      return said(answer, todoDetail(answer.todo).join('\n'));
    }
    if (sub === 'link' || sub === 'unlink') {
      exactly(1, '<id> <url>');
      const answer = await call('POST', `${path}/${sub === 'link' ? 'links' : 'links/remove'}`, { url: more[0] });
      return said(answer, `${sub === 'link' ? 'Linked' : 'Unlinked'}: ${todoLine(answer.todo)}`);
    }
    if (sub === 'hand-over') {
      exactly(1, '<id> <login> [--note "<text>"]');
      if (!/^@?[A-Za-z0-9-]{1,39}$/.test(more[0])) throw new Refused('give the GitHub login to hand it to');
      const answer = await call('POST', `${path}/hand-over`, { to: more[0].replace(/^@/, ''), ...(flags.note ? { note: flags.note } : {}) });
      return said(answer, `Handed to @${plain(answer.todo.owner, 39)}: ${todoLine(answer.todo)}`);
    }
    if (sub === 'done' || sub === 'reopen') {
      exactly(0, sub === 'done' ? '<id> [--when-merged]' : '<id>');
      const answer = await call('POST', `${path}/done`, sub === 'reopen' ? { done: false } : { when: flags.whenMerged ? 'merged' : 'now' });
      const { todo } = answer;
      if (todo.doneAt) return said(answer, `Done: ${todoLine(todo)}`);
      if (answer.whenMerged) return said(answer, `Tied to this session: ${todoLine(todo)}\nThe console marks it done once this session's pull request merges.`);
      return said(answer, `Open again: ${todoLine(todo)}`);
    }
    if (sub === 'remove') {
      exactly(0, '<id>');
      const answer = await call('POST', `${path}/remove`, {});
      return said(answer, `Removed todo ${plain(id, 8)}`);
    }
    // start
    if (flags.agent && !AGENT_IDS.includes(flags.agent)) throw new Refused(`--agent is ${AGENT_IDS.join(', ')}`);
    const prompt = more.length || flags.promptFile ? await words2text(more, 'give the prompt in quotes, --prompt-file <file>, or nothing for the todo alone') : '';
    const answer = await call('POST', `${path}/start`, {
      ...(prompt ? { prompt } : {}), ...(flags.repo ? { project: flags.repo } : {}), ...(flags.name ? { name: flags.name } : {}),
      ...(flags.agent ? { agent: flags.agent } : {}), ...(flags.model ? { model: flags.model } : {}), ...(flags.effort ? { effort: flags.effort } : {}),
      ...(flags.separate ? { separate: true } : {}),
    });
    const { session } = answer;
    return said(answer, [
      `Started session ${session.id} on the todo ${plain(id, 8)}${session.title ? `: ${plain(session.title, 200)}` : ''}, ${session.separate ? 'on its own' : 'as part of this session\'s work'}`,
      `  ${session.url}`,
      ...(answer.notLinked ? [`  ${plain(answer.notLinked, 300)}`] : []),
      `Follow it with: woodshed-session get ${session.id}`,
    ].join('\n'));

  }

  // ---- agents beside this session's own (console/sessionStarts.mjs /agents, statusd's agents.mjs) ----
  async function agentCommand([sub, ...rest]) {
    const AGENT_RE = /^agent-[2-9]$/;
    if (sub === 'list') {
      const { agents = [] } = await call('GET', '/agents');
      if (flags.json) return say(JSON.stringify({ agents })), 0;
      say(agents.length ? agents.map((a) => `${a.id}  ${a.state ?? 'unknown'}  ${a.agent}${a.model ? ` ${a.model}` : ''}`).join('\n') : 'No agents beside this session\'s own.');
      return 0;
    }
    if (sub === 'new') {
      const prompt = await words2text(rest, 'give the agent its first prompt: in quotes, --prompt-file <file>, or - to read it from stdin');
      if (flags.agent && !['claude', 'codex'].includes(flags.agent)) throw new Refused('--agent is claude or codex');
      const sentAt = new Date().toISOString();
      const { agent } = await call('POST', '/agents', {
        prompt, ...(flags.agent ? { agent: flags.agent } : {}), ...(flags.model ? { model: flags.model } : {}), ...(flags.effort ? { effort: flags.effort } : {}),
      });
      if (flags.json && !flags.wait) return say(JSON.stringify({ agent })), 0;
      say(`Started ${agent.id}: ${agent.agent}${agent.model ? ` ${agent.model}` : ''}, beside this session's own agent, in this checkout`);
      if (!flags.wait) return say(`Follow it with: woodshed-session agent read ${agent.id}`), 0;
      return await agentWaitAndRead(agent.id, sentAt);
    }
    const [id, ...words] = rest;
    if (!AGENT_RE.test(id ?? '')) throw new Refused(`give the agent's id: woodshed-session agent ${sub ?? '<new|list|send|read|stop>'} agent-2 (agent list shows them)`);
    if (sub === 'send') {
      const said = await words2text(words, 'give the message: in quotes, --prompt-file <file>, or - to read it from stdin');
      const sentAt = new Date().toISOString();
      const sent = await call('POST', `/agents/${id}/send`, { text: said });
      say(sent.held ? `Held for ${id}: it gets it once its turn ends` : `Sent to ${id}`);
      return flags.wait ? await agentWaitAndRead(id, sentAt) : 0;
    }
    if (sub === 'read') {
      const last = flags.last === undefined ? 10 : Number.parseInt(flags.last, 10);
      if (!(last > 0)) throw new Refused('--last is a number of entries');
      const { entries = [] } = await call('GET', `/agents/${id}/transcript?limit=${Math.max(last * 3, 50)}`);
      const shown = entries.filter((e) => (e.role === 'user' || e.role === 'assistant') && e.text?.trim()).slice(-last);
      if (flags.json) return say(JSON.stringify({ entries: shown })), 0;
      say(shown.length ? shown.map(entryLines).join('\n') : 'Nothing said yet.');
      return 0;
    }
    if (sub === 'stop') {
      await call('POST', `/agents/${id}/stop`, {});
      say(`Stopped ${id}`);
      return 0;
    }
    throw new Refused('woodshed-session agent new | list | send | read | stop');
  }

  // An agent beside this one is in the same container: its state is read every few seconds until it worked on what was
  // sent and is back at its prompt, or never took it up.
  async function agentWaitAndRead(id, sentAt) {
    const started = Date.now();
    let worked = false;
    let agent;
    for (;;) {
      const { agents = [] } = await call('GET', '/agents');
      agent = agents.find((a) => a.id === id);
      if (!agent) throw new Refused(`${id} is no longer running`);
      if (agent.state === 'working') worked = true;
      const held = (agent.heldIds ?? []).length > 0;
      const settled = ['done', 'needs-you', 'idle'].includes(agent.state);
      if (!held && worked && settled) break;
      // A turn shorter than the gap between two reads is never seen working: what it wrote since says it worked.
      if (!held && !worked && settled) {
        const { entries = [] } = await call('GET', `/agents/${id}/transcript?limit=20`);
        if (entries.some((e) => e.role === 'assistant' && e.text?.trim() && e.at && e.at > sentAt)) break;
      }
      if (!held && !worked && Date.now() - started > AGENT_NO_REPLY_MS) {
        say(`${id} did not take it up: nothing held for it, and it did not start working`);
        return 0;
      }
      await sleep(AGENT_POLL_MS);
    }
    const { entries = [] } = await call('GET', `/agents/${id}/transcript?limit=50`);
    const said = entries.filter((e) => e.role === 'assistant' && e.text?.trim() && (!e.at || e.at > sentAt));
    if (flags.json) return say(JSON.stringify({ agent, said })), 0;
    say(`${id}  ${agent.state}`);
    if (agent.state === 'needs-you') say('  it needs its person: a question or an approval on its screen');
    if (said.length) say(said.map(entryLines).join('\n'));
    return 0;
  }

  // The console answers a wait at least every few minutes: ask again until it is over.
  async function waitFor(id, mode) {
    for (;;) {
      const answer = await call('GET', `/sessions/${id}/wait?for=${mode}`, null, { timeoutMs: WAIT_REQUEST_MS });
      if (!answer.waiting) return answer;
    }
  }

  function printWaited(session, { answer, waitingOnYou }) {
    if (flags.json) return say(JSON.stringify({ session, ...(answer ? { reply: answer } : {}), ...(waitingOnYou ? { waitingOnYou: true } : {}) })), 0;
    say(describe(session).join('\n'));
    if (answer) say(`[replied ${String(answer.at ?? '').slice(11, 16)}] ${answer.text.trim()}`);
    else say(`  it is waiting on this session: answer it with woodshed-session send ${session.id} "<answer>" (or reply, to the session that started this one), and end your turn`);
    return 0;
  }

  async function waitAndRead(id, sentAt) {
    const { session, noReply, deliveredAt, reply: answer, waitingOnYou } = await waitFor(id, 'reply');
    // It answered with a message of its own (woodshed-session reply or send) while this waited: that is the answer.
    if (answer || waitingOnYou) return printWaited(session, { answer, waitingOnYou });
    // From when it went in: a message held behind a turn is answered after that turn, which is not its answer.
    const from = deliveredAt && deliveredAt > sentAt ? deliveredAt : sentAt;
    let entries = [];
    if (session.status === 'running' && !noReply) {
      try {
        ({ entries } = await call('GET', `/sessions/${id}/transcript?limit=50&since=${encodeURIComponent(from)}`));
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        say(`(its conversation was not read: ${err.message})`);
      }
    }
    const said = entries.filter((e) => e.role === 'assistant');
    if (flags.json) return say(JSON.stringify({ session, noReply: Boolean(noReply), said })), 0;
    say([...describe(session), ...waited(session, noReply)].join('\n'));
    if (said.length) say(said.map(entryLines).join('\n'));
    return 0;
  }

  async function leaveInInbox(words) {
    if (flags.wait) throw new Refused('--inbox leaves a message and ends the turn: leave out --wait, and the answer comes typed in here');
    const said = await words2text(words, 'give the message: in quotes, --prompt-file <file>, or - to read it from stdin');
    const sent = await call('POST', '/inbox', { text: said, ...(flags.question ? { question: true } : {}) });
    if (flags.json) return say(JSON.stringify(sent)), 0;
    say(`Left in the inbox of the agent outside: it reads it when it next asks.${flags.question ? ' End your turn: its answer comes typed in here.' : ''}`);
    return 0;
  }

  try {
    if (command === 'list') {
      const { sessions = [] } = await call('GET', flags.all ? '/sessions?all=1' : '/sessions');
      if (flags.json) return say(JSON.stringify({ sessions })), 0;
      if (!sessions.length) say(flags.all ? 'Your person has no other private session.' : 'This session has started no sessions. list --all shows every session of your person\'s.');
      for (const s of sessions) say(describe(s).join('\n'));
      return 0;
    }
    if (command === 'get') {
      const [id] = args;
      if (!ID_RE.test(id ?? '') || args.length > 1) throw new Refused('give the id of one session: woodshed-session get <id>');
      const { session } = await call('GET', `/sessions/${id}`);
      say(flags.json ? JSON.stringify({ session }) : describe(session).join('\n'));
      return 0;
    }
    if (flags.inbox && command !== 'reply') throw new Refused('--inbox goes with reply');
    if (command === 'send' || command === 'reply') {
      if (flags.inbox) return await leaveInInbox(args);
      let to;
      let toOrchestrator = false;
      let unstarted = false;
      let words = args;
      if (command === 'send') {
        [to, ...words] = args;
        if (!ID_RE.test(to ?? '')) throw new Refused('give the id of a session of your person\'s: woodshed-session send <id> "<message>" (list --all shows them)');
      } else {
        // The starter, or with none (the person started this session), their orchestrator while it is on (a console from
        // before it names none).
        const { startedFrom, orchestrator = null, inbox = false } = await call('GET', '/sessions');
        // Nobody else to answer: the agent outside that started it, or wrote to it.
        if (!startedFrom && !orchestrator && inbox) return await leaveInInbox(words);
        if (!startedFrom && !orchestrator) throw new Refused('no session started this one, and your person has no orchestrator on: ask your person here, and end your turn');
        to = (startedFrom ?? orchestrator).id;
        toOrchestrator = !startedFrom;
        // On, but it has never run: no session to name yet. The console keeps the message for it.
        unstarted = toOrchestrator && !to;
      }
      // A question waits for its answer with the turn ended, which shows this session as asking; waiting in the turn
      // would not, and the answer comes typed in either way.
      if (flags.question && flags.wait) throw new Refused('--question asks and ends the turn: leave out --wait, and the answer comes typed in here');
      const said = await words2text(words, 'give the message: in quotes, --prompt-file <file>, or - to read it from stdin');
      const sent = await call('POST', unstarted ? '/orchestrator/messages' : `/sessions/${to}/messages`, { text: said, ...(flags.question ? { question: true } : {}) });
      if (flags.json && !flags.wait) return say(JSON.stringify(sent)), 0;
      if (sent.notStarted) {
        return say(`Held for your person's orchestrator, which has not run yet: it gets it as it starts. ${flags.question
          ? 'Your question starts it, when its When it runs setting on My settings lets it be woken; the answer comes typed in here.'
          : 'A message alone does not start it: send it with --question to ask it something and have it started.'}`), 0;
      }
      // The console's answer names whom it went to: an orchestrator started since GET /sessions has an id now.
      to = sent.session?.id ?? to;
      const named = toOrchestrator ? `your person's orchestrator (session ${to})` : `session ${to}`;
      say(sent.held ? `Held for ${named}: it gets it once it is at its prompt (${sent.session?.status}${sent.session?.state ? `, ${sent.session.state}` : ''})`
        : `Sent to ${named}${sent.unknown ? ' (the console did not hear back in time: it may have gone in)' : ''}`);
      // A reply answers what the other session asked: it may be waiting for this very answer, so it is not waited on.
      if (command === 'reply') return 0;
      if (!flags.wait) return say(`Wait for it with: woodshed-session wait ${to} --reply`), 0;
      return await waitAndRead(to, sent.sentAt);
    }
    if (command === 'wait') {
      const [id] = args;
      if (!ID_RE.test(id ?? '') || args.length > 1) throw new Refused('give the id of one session: woodshed-session wait <id>');
      const { session, noReply, reply: answer, waitingOnYou } = await waitFor(id, flags.reply ? 'reply' : 'settled');
      if (answer || waitingOnYou) return printWaited(session, { answer, waitingOnYou });
      say(flags.json ? JSON.stringify({ session, noReply: Boolean(noReply) }) : [...describe(session), ...waited(session, noReply)].join('\n'));
      return 0;
    }
    if (command === 'read') {
      const [id] = args;
      if (!ID_RE.test(id ?? '') || args.length > 1) throw new Refused('give the id of one session: woodshed-session read <id>');
      const last = flags.last === undefined ? 10 : Number.parseInt(flags.last, 10);
      if (!(last > 0)) throw new Refused('--last is a number of entries');
      const since = flags.since ? new Date(flags.since) : null;
      if (since && Number.isNaN(since.getTime())) throw new Refused('--since is a time, as 2026-11-24T12:00:00Z');
      const { entries, memory } = await call('GET', `/sessions/${id}/transcript?limit=${Math.max(last, 50)}${since ? `&since=${encodeURIComponent(since.toISOString())}` : ''}`);
      const shown = entries.slice(-last);
      if (flags.json) return say(JSON.stringify({ entries: shown, ...(memory ? { memory } : {}) })), 0;
      // First, so an agent reading the last lines of a conversation that stopped short knows why.
      const notice = memoryLines(memory);
      if (notice.length) say(notice.map((l) => l.trim()).join('\n'));
      say(shown.length ? shown.map(entryLines).join('\n') : 'Nothing said yet.');
      return 0;
    }
    if (command === 'agent') return await agentCommand(args);
    if (command === 'todo') return await todoCommand(args);
    if (command === 'rename') {
      const [first, ...rest] = args;
      const other = ID_RE.test(first ?? '') && rest.length ? first : null;
      const name = (other ? rest : args).join(' ').trim();
      if (!name) throw new Refused('give the name: woodshed-session rename "<name>", or rename <id> "<name>" for another session');
      const { session } = await call('POST', other ? `/sessions/${other}/rename` : '/rename', { name });
      say(flags.json ? JSON.stringify({ session }) : `Renamed ${session.id}: ${session.title}`);
      return 0;
    }
    if (command === 'show') {
      const [id] = args;
      if (!ID_RE.test(id ?? '') || args.length > 1) throw new Refused('give the id of one session: woodshed-session show <id> [--beside | --below | --replace] [--tab chat|tui|terminal|review]');
      if (flags.tab !== undefined && !SHOW_TABS.includes(flags.tab)) throw new Refused(`--tab is ${SHOW_TABS.join(', ')}`);
      const where = flags.where ?? 'beside';
      let answer;
      try {
        answer = await call('POST', '/sessions/show', { id, where, ...(flags.tab ? { tab: flags.tab } : {}) });
      } catch (err) {
        // Turned off on My settings: said as it is, and nothing was opened.
        if (err instanceof Refused && /arrange my page/.test(err.message)) throw new Refused(`not shown: ${err.message}`);
        throw err;
      }
      say(flags.json ? JSON.stringify(answer) : showLine(answer, where));
      return answer.shown > 0 ? 0 : 1;
    }
    if (command === 'stop' || command === 'resume') {
      const [id] = args;
      if (!ID_RE.test(id ?? '') || args.length > 1) throw new Refused(`give the id of one session: woodshed-session ${command} <id>`);
      const { session } = await call('POST', `/sessions/${id}/${command}`, {});
      say(flags.json ? JSON.stringify({ session }) : describe(session).join('\n'));
      return 0;
    }
    const prompt = await words2text(args, 'give the new session its first prompt: --prompt-file <file>, the prompt in quotes, or - to read it from stdin');
    if (flags.agent && !AGENT_IDS.includes(flags.agent)) throw new Refused(`--agent is ${AGENT_IDS.join(', ')}`);
    const { session } = await call('POST', '/sessions', {
      prompt, ...(flags.branch ? { branch: flags.branch } : {}), ...(flags.repo ? { project: flags.repo } : {}), ...(flags.name ? { name: flags.name } : {}),
      ...(flags.agent ? { agent: flags.agent } : {}), ...(flags.model ? { model: flags.model } : {}), ...(flags.effort ? { effort: flags.effort } : {}),
      ...(flags.separate ? { separate: true } : {}),
    });
    if (flags.json) return say(JSON.stringify({ session })), 0;
    say(`Started session ${session.id}${session.title ? `: ${session.title}` : ''}, ${session.separate ? 'on its own' : 'as part of this session\'s work'}`);
    say(`  ${session.url}`);
    say(`  branch ${session.branch ?? 'not named yet'}, ${session.status === 'queued' ? 'waiting in line (the person has as many running as the console allows)' : session.status}`);
    say(`Follow it with: woodshed-session get ${session.id}`);
    return 0;
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
    stderr.write(`woodshed-session: ${err.message}\n`);
    return 1;
  }
}

/**
 * `woodshed-session image`: the session API's GET /image-builds, on the session's own token, printed. With --wait it
 * asks again every IMAGE_POLL_MS until the newest build is pushed and no newer image is wanted, or it failed.
 * @returns {Promise<number>}
 */
async function imageCommand({ args, flags, env, fetchFn, readFile, say, sleep, now, buildShaFile }) {
  if (args.length) throw new Refused('image takes no words: woodshed-session image [--wait] [--json]');
  if (flags.timeout !== undefined && !flags.wait) throw new Refused('--timeout is for --wait');
  const minutes = flags.timeout === undefined ? IMAGE_WAIT_DEFAULT_MIN : Number(flags.timeout);
  if (!(minutes > 0 && minutes <= IMAGE_WAIT_MAX_MIN)) throw new Refused(`--timeout is a number of minutes, at most ${IMAGE_WAIT_MAX_MIN}`);
  const origin = String(env.WOODSHED_CONSOLE_URL ?? '').replace(/\/+$/, '');
  const token = String(env.SESSION_TOKEN ?? '');
  if (!origin || !token) throw new Refused('this session has no session API to ask (WOODSHED_CONSOLE_URL and SESSION_TOKEN): a console that runs none builds no images here');
  let builtFrom = null;
  try {
    builtFrom = readFile(buildShaFile).trim() || null;
  } catch {
    // An image with no checkout (or from before the record) says nothing: the console goes by the session alone.
  }
  const url = `${origin}/image-builds${builtFrom && /^[0-9a-f]{7,40}$/.test(builtFrom) ? `?builtFrom=${builtFrom}` : ''}`;

  // A failure that passes (the console restarting, the program's hook failing once or slow) is `missed`: --wait asks
  // again rather than give up on a wait that may run two hours. A refusal (401, 404, any other 4xx) ends it.
  async function ask(timeoutMs = REQUEST_MS) {
    let res;
    try {
      res = await fetchFn(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
    } catch (err) {
      throw Object.assign(new Refused(`could not reach the console: ${err.cause?.message ?? err.message}`), { missed: true });
    }
    let answer = null;
    try {
      answer = await res.json();
    } catch {
      // Said by the status below.
    }
    if (res.status === 404 && (!answer?.error || answer.error === 'not found')) throw new Refused('the console answered 404: a console from before GET /image-builds');
    if (res.status === 401) throw new Refused('the console refused this session\'s token (401): the session is no longer active');
    if (res.status >= 400) {
      throw Object.assign(new Refused(answer?.error ? String(answer.error) : `the console answered ${res.status}`), { missed: res.status >= 500 });
    }
    return answer ?? {};
  }

  // The wait's budget starts before its first ask, and no ask runs past it.
  const until = now() + minutes * 60_000;
  let answer = await ask(flags.wait ? Math.min(REQUEST_MS, until - now()) : REQUEST_MS);
  if (!flags.wait) {
    say(flags.json ? JSON.stringify(answer) : imageLines(answer).join('\n'));
    return 0;
  }
  let said = null;
  for (;;) {
    const settled = buildsSettled(answer.builds);
    // Each change of the newest build's state is said once, so a long wait shows how it goes.
    const latest = answer.builds?.latest;
    const progress = latest ? `newest build ${buildName(latest)}: ${latest.state ?? 'unknown'}${answer.builds.newerWanted ? ', a newer image is wanted' : ''}` : null;
    if (!flags.json && progress && progress !== said) say(`${new Date(now()).toISOString().slice(11, 16)} UTC  ${progress}`);
    said = progress ?? said;
    if (settled || now() >= until) {
      if (flags.json) say(JSON.stringify({ ...answer, waited: settled ?? 'timed out' }));
      else {
        say(imageLines(answer).join('\n'));
        if (!settled) say(`Still not done after ${minutes} min: woodshed-session image --wait again, or start nothing on this repo yet.`);
      }
      if (settled === 'unknown' && !flags.json) say('The console does not say the newest build\'s state: nothing to wait for here.');
      return settled === 'pushed' ? 0 : 1;
    }
    await sleep(Math.min(IMAGE_POLL_MS, Math.max(0, until - now())));
    if (now() >= until) continue;
    try {
      answer = await ask(Math.min(REQUEST_MS, until - now()));
    } catch (err) {
      if (!err.missed) throw err;
      // The last answer stands; said once per kind of failure, so a restart does not fill the output.
      const missed = `missed an ask: ${err.message}; asking again`;
      if (!flags.json && missed !== said) say(`${new Date(now()).toISOString().slice(11, 16)} UTC  ${missed}`);
      said = missed;
    }
  }
}

/**
 * @returns {'pushed'|'failed'|'unknown'|null}  how a wait on these builds ends, or null while it goes on: no builds at
 *   all is nothing to wait for (`pushed`), and an answer with no newest build's state cannot say a build was pushed
 *   (`unknown`, exit 1) unless a newer image is wanted, which is waited on
 */
export function buildsSettled(builds) {
  if (!builds) return 'pushed';
  const state = builds.latest?.state;
  if (state === 'failed') return 'failed';
  if (!builds.latest || !BUILD_STATES.has(state)) return builds.newerWanted ? null : 'unknown';
  return state === 'pushed' && !builds.newerWanted ? 'pushed' : null;
}

function buildName(build) {
  return build?.id != null ? String(build.id) : 'with no id';
}

function short(commit) {
  return typeof commit === 'string' && /^[0-9a-f]{12,40}$/.test(commit) ? commit.slice(0, 12) : commit;
}

/** @returns {string}  one build's facts, those the program gave */
function buildFacts(build) {
  const at = (t) => (typeof t === 'string' ? t.replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, ' UTC') : t);
  return [
    build.corePin ? `core ${short(build.corePin)}` : null,
    build.repoCommit ? `repo ${short(build.repoCommit)}` : null,
    build.pushedAt ? `pushed ${at(build.pushedAt)}` : build.startedAt ? `started ${at(build.startedAt)}` : build.queuedAt ? `queued ${at(build.queuedAt)}` : null,
  ].filter(Boolean).join(', ');
}

/** @returns {string[]}  the lines `image` prints for the console's answer */
export function imageLines(answer) {
  const { repo, builds } = answer ?? {};
  if (!builds) return [`No session image builds for ${repo ?? 'this repo'}: the console has none on record.`];
  const lines = [`Session image builds of ${repo ?? builds.repo ?? 'this repo'}`];
  const row = (label, build, extra = '') => {
    const facts = buildFacts(build);
    lines.push(`  ${label} ${buildName(build)}${extra}${facts ? ` (${facts})` : ''}`);
  };
  if (builds.current) row('This session runs: build', builds.current);
  else lines.push('  This session runs: an image the console cannot place (from before its build records, or built elsewhere)');
  if (builds.serving) row('New sessions get: build', builds.serving);
  if (builds.latest) {
    const state = BUILD_STATES.has(builds.latest.state) ? builds.latest.state : String(builds.latest.state ?? 'unknown');
    row('Newest build:     ', builds.latest, `, ${state}`);
    if (state === 'failed' && builds.latest.failure) lines.push(`    failed: ${String(builds.latest.failure).split('\n')[0].slice(0, 300)}`);
  } else lines.push('  Newest build: none');
  if (builds.newerWanted) lines.push('  A newer image is wanted than the one new sessions get: sessions started now get the old one. Wait with woodshed-session image --wait.');
  else if (builds.latest?.state === 'pushed') lines.push('  New sessions get the newest image.');
  return lines;
}

/** @returns {string}  what `show` says of the console's answer */
export function showLine({ shown = 0, pages = 0 } = {}, where = 'beside') {
  if (shown > 0) return `shown ${where === 'replace' ? 'in place of this session' : `${where} this session`} on ${shown} page${shown === 1 ? '' : 's'}`;
  return pages > 0 ? 'not shown: no open page has this session' : 'not shown: your person has no console page open in front (a page in a background tab does not count)';
}

/** @returns {string[]}  what a wait's end says beyond the session's own lines */
function waited(session, noReply) {
  if (noReply) return ['  it did not take up what was sent: nothing held for it, and it did not start working'];
  if (session.state === 'needs-you') return ['  it needs its person: a question or an approval on its screen'];
  return [];
}

/** @returns {string}  one entry of a conversation, as `read` prints it */
function entryLines(e) {
  const who = e.role === 'assistant' ? 'said' : 'asked';
  const at = e.at ? ` ${String(e.at).slice(11, 16)}` : '';
  return `[${who}${at}] ${e.text.trim()}`;
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

if (isMain(import.meta.url)) {
  // `woodshed-session list | head`: a reader that stops early is no failure of this command.
  process.stdout.on('error', (err) => {
    if (err.code === 'EPIPE') process.exit(process.exitCode ?? 0);
    throw err;
  });
  process.exitCode = await run({ argv: process.argv.slice(2), env: process.env, stdout: process.stdout, stderr: process.stderr });
}
