// What a session's agent may do on an MCP server, tool by tool (README.md, "MCP servers", "Tool rules"). Kept apart from
// the servers themselves (mcpServers.mjs: who gets a server) and enforced in the relay (mcpRelay.mjs), outside the session.
//
// A server's rules: {mode, default, tools, repos}
//   mode      'enforce' (the default) refuses what a rule blocks; 'log' only records what it would have refused, so an admin
//             can try rules on real calls before they bite
//   default   what a tool no rule names gets, a tool that appeared after the rules were set included. Unset it is `block`:
//             a server with any rules refuses what nobody ruled on, and an admin who wants otherwise says so
//   tools     {<tool name or prefix*>: 'allow' | 'ask' | 'block'}: `ask` holds the call until a person approves it
//             (mcpApprovals.mjs), and refuses it when nobody does within `askMinutes` (default 10)
//   repos     {<owner/name>: {default?, tools}}   what differs for sessions of one repo: its rules are read first, then the
//             server's, then the default
//
// A tool is matched without case. An exact name beats a `prefix*`; of several matching, the strictest wins, so
// `delete_*: block` is not undone by a looser one.

const NAME_RE = /^[\w.\-:/ ]{1,128}\*?$/;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const ACTIONS = ['allow', 'ask', 'block'];
const MODES = new Set(['enforce', 'log']);
const MAX_RULES = 500;
const STRICTNESS = { allow: 0, ask: 1, block: 2 };

const shown = (message, status = 400) => Object.assign(new Error(message), { shown: true, status });

export const DEFAULT_ACTION = 'block';

function checkTools(input, where) {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw shown(`${where} tools must be an object of tool name to allow, ask or block`);
  const out = {};
  for (const [rawName, rawAction] of Object.entries(input)) {
    const name = String(rawName).trim();
    if (!NAME_RE.test(name)) throw shown(`${where}: "${name.slice(0, 40)}" is not a tool name (letters, digits, _ - . : /, and a * only at the end for a prefix)`);
    const action = String(rawAction);
    if (!ACTIONS.includes(action)) throw shown(`${where}: ${name} must be allow, ask or block, not ${action.slice(0, 20)}`);
    // The same name typed in two cases is one rule, and the stricter one.
    const key = Object.keys(out).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key) {
      if (STRICTNESS[action] > STRICTNESS[out[key]]) out[key] = action;
    } else out[name] = action;
  }
  return out;
}

/**
 * @param {unknown} input  rules as an admin or a program sent them
 * @returns {object|null}  the rules in their stored shape, or null for none: a server with none behaves as before
 * @throws {Error}  shown, with what is wrong
 */
export function checkToolRules(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw shown('rules must be an object');
  const mode = input.mode === undefined ? 'enforce' : String(input.mode);
  if (!MODES.has(mode)) throw shown('mode must be enforce or log');
  let defaultAction = null;
  if (input.default !== undefined && input.default !== null && input.default !== '') {
    defaultAction = String(input.default);
    if (!ACTIONS.includes(defaultAction)) throw shown(`default must be allow, ask or block`);
  }
  let askMinutes = null;
  if (input.askMinutes !== undefined && input.askMinutes !== null && input.askMinutes !== '') {
    askMinutes = Number(input.askMinutes);
    if (!Number.isInteger(askMinutes) || askMinutes < 1 || askMinutes > 60) throw shown('askMinutes must be a whole number of minutes from 1 to 60');
  }
  const tools = checkTools(input.tools, 'rules');
  const repos = {};
  if (input.repos !== undefined && input.repos !== null) {
    if (typeof input.repos !== 'object' || Array.isArray(input.repos)) throw shown('repos must be an object of owner/name to rules');
    for (const [rawRepo, value] of Object.entries(input.repos)) {
      const repo = String(rawRepo).trim().toLowerCase();
      if (!REPO_RE.test(repo)) throw shown(`${rawRepo.slice(0, 60)} is not a repo (owner/name)`);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw shown(`${repo}'s rules must be an object`);
      let repoDefault = null;
      if (value.default !== undefined && value.default !== null && value.default !== '') {
        repoDefault = String(value.default);
        if (!ACTIONS.includes(repoDefault)) throw shown(`${repo}: default must be allow, ask or block`);
      }
      const repoTools = checkTools(value.tools, repo);
      if (repoDefault || Object.keys(repoTools).length) repos[repo] = { ...(repoDefault && { default: repoDefault }), tools: repoTools };
    }
  }
  const count = Object.keys(tools).length + Object.values(repos).reduce((n, r) => n + Object.keys(r.tools).length, 0);
  if (count > MAX_RULES) throw shown(`at most ${MAX_RULES} tool rules for one server`);
  // Nothing set is no rules at all, whatever the mode says.
  if (!defaultAction && !count) return null;
  return { mode, ...(defaultAction && { default: defaultAction }), ...(askMinutes && { askMinutes }), tools, repos };
}

/** @returns {boolean} */
export const hasRules = (rules) => Boolean(rules);

function lookup(tools, name) {
  const wanted = name.toLowerCase();
  let exact = null;
  let strictest = null;
  for (const [pattern, action] of Object.entries(tools)) {
    const p = pattern.toLowerCase();
    if (p.endsWith('*') ? wanted.startsWith(p.slice(0, -1)) : p === wanted) {
      const isExact = !p.endsWith('*');
      if (isExact) exact = !exact || STRICTNESS[action] > STRICTNESS[exact.action] ? { action, rule: pattern } : exact;
      else if (!strictest || STRICTNESS[action] > STRICTNESS[strictest.action]) strictest = { action, rule: pattern };
    }
  }
  return exact ?? strictest;
}

/**
 * What the rules say of one tool for a session of one repo.
 * @param {object} rules  checkToolRules' answer
 * @param {string|null} repo  owner/name
 * @param {string} tool
 * @returns {{action: 'allow'|'ask'|'block', rule: string|null, layer: 'repo'|'server'|'default'}}
 *   `rule` is the entry that decided (null for a default)
 */
export function decide(rules, repo, tool) {
  const own = repo ? rules.repos?.[String(repo).toLowerCase()] : null;
  const fromRepo = own && lookup(own.tools, tool);
  if (fromRepo) return { ...fromRepo, layer: 'repo' };
  const fromServer = lookup(rules.tools, tool);
  if (fromServer) return { ...fromServer, layer: 'server' };
  return { action: own?.default ?? rules.default ?? DEFAULT_ACTION, rule: null, layer: 'default' };
}

// What a client may say to a server that is not a tool call. Anything else is refused while rules exist: a method this
// code does not know may run a tool by another name.
const PASSIVE_METHODS = new Set([
  'initialize', 'ping', 'tools/list', 'resources/list', 'resources/templates/list', 'resources/read', 'resources/subscribe',
  'resources/unsubscribe', 'prompts/list', 'prompts/get', 'completion/complete', 'logging/setLevel',
]);

const isNotification = (method) => method.startsWith('notifications/');

/**
 * Reads what a request body asks of an MCP server.
 * @param {Buffer} body
 * @returns {{ok: true, messages: object[], batch: boolean, calls: {tool: string, id: unknown}[]}|{ok: false, why: string}}
 *   `calls` are its tool calls; `ok: false` is a body the relay cannot read as JSON-RPC, or one that asks for a method
 *   it does not know
 */
export function readRequest(body) {
  let parsed;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return { ok: false, why: 'the request is not JSON the console can read' };
  }
  const batch = Array.isArray(parsed);
  const messages = batch ? parsed : [parsed];
  if (!messages.length) return { ok: false, why: 'the request is an empty batch' };
  const calls = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, why: 'the request has a message that is not a JSON-RPC object' };
    if (m.method === undefined) {
      // A client's answer to the server's own request (sampling, roots): it runs no tool.
      if ('result' in m || 'error' in m) continue;
      return { ok: false, why: 'the request has a message with no method' };
    }
    if (typeof m.method !== 'string') return { ok: false, why: 'the request has a method that is not a string' };
    if (m.method === 'tools/call') {
      const tool = m.params?.name;
      if (typeof tool !== 'string' || !tool) return { ok: false, why: 'a tools/call names no tool the console can read' };
      calls.push({ tool, id: m.id ?? null, args: m.params?.arguments, notification: m.id === undefined });
    } else if (!PASSIVE_METHODS.has(m.method) && !isNotification(m.method)) {
      return { ok: false, why: `the console does not relay ${m.method.slice(0, 60)} to a server whose tools have rules` };
    }
  }
  return { ok: true, messages, batch, calls };
}

/** The words the agent is given for a refused call. */
export function refusalText({ server, tool, why, by = null }) {
  if (why === 'denied') return `The console did not run ${tool}: ${by ? `@${by}` : 'a person'} denied it when asked. It is a decision of the console, not a fault of the server; do not try another way round it.`;
  if (why === 'timed-out') return `The console did not run ${tool}: ${server}'s rules ask a person first, and nobody approved it in time. Ask the person to approve it, then try once more.`;
  if (why === 'nobody') return `The console did not run ${tool}: ${server}'s rules ask a person first, and this session is not one anyone is watching (it is not running), so nobody could be asked.`;
  if (why === 'busy') return `The console did not run ${tool}: ${server}'s rules ask a person first, and this session already has too many calls waiting for one. Wait for those, then try again.`;
  if (why === 'cut') return `The console did not run ${tool}: the session was locked down while it waited for a person to approve it.`;
  const ruleText = why === 'default'
    ? `${server}'s tool rules do not list it, and a server with rules blocks what they do not list`
    : `an admin of this console blocked it on ${server}`;
  return `The console did not run ${tool}: ${ruleText}. This is a rule of the console, not a fault of the server; do not try another way round it, and tell the person if you need it.`;
}

const ruleCount = (rules) => (rules ? Object.keys(rules.tools).length + Object.values(rules.repos).reduce((n, r) => n + Object.keys(r.tools).length, 0) : 0);

/** @returns {string[]}  each rule that differs between two sets, as "<where> <tool> <was> -> <now>", for the log */
function differences(before, after) {
  const flat = (rules) => {
    const out = new Map();
    if (!rules) return out;
    for (const [t, a] of Object.entries(rules.tools)) out.set(`server ${t}`, a);
    for (const [r, v] of Object.entries(rules.repos)) {
      if (v.default) out.set(`${r} (default)`, v.default);
      for (const [t, a] of Object.entries(v.tools)) out.set(`${r} ${t}`, a);
    }
    if (rules.default) out.set('server (default)', rules.default);
    if (rules.askMinutes) out.set('server (ask minutes)', String(rules.askMinutes));
    return out;
  };
  const was = flat(before);
  const now = flat(after);
  const lines = [];
  for (const [k, a] of now) if (was.get(k) !== a) lines.push(`${k}: ${was.get(k) ?? 'none'} -> ${a}`);
  for (const [k, a] of was) if (!now.has(k)) lines.push(`${k}: ${a} -> none`);
  return lines.slice(0, 50);
}

/**
 * Where the rules are kept: `mcpToolRules` in state.json, by server name, whatever keeps the server list (an embedding
 * program's included).
 * @param {{store: {state: object, save: () => void}, now?: () => number}} deps
 */
export function createToolRules({ store, now = Date.now }) {
  const kept = () => (store.state.mcpToolRules && typeof store.state.mcpToolRules === 'object' ? store.state.mcpToolRules : {});

  /** @returns {object|null}  a server's rules */
  const get = (name) => kept()[name]?.rules ?? null;

  /** @returns {Record<string, {rules: object, updatedBy: string, updatedAt: string}>} */
  const all = () => ({ ...kept() });

  /**
   * @param {{name: string, rules: unknown, by: string}} args  `rules` null (or none set) clears them
   * @returns {object|null}  the rules as kept
   */
  function set({ name, rules, by }) {
    const checked = checkToolRules(rules);
    const before = get(name);
    const next = { ...kept() };
    if (checked) next[name] = { rules: checked, updatedBy: by, updatedAt: new Date(now()).toISOString() };
    else delete next[name];
    store.state.mcpToolRules = next;
    store.save();
    console.log(checked ? (before ? 'mcpToolRules: rules changed' : 'mcpToolRules: rules set') : 'mcpToolRules: rules cleared', {
      name, by, mode: checked?.mode ?? null, default: checked ? checked.default ?? `${DEFAULT_ACTION} (unset)` : null,
      rules: ruleCount(checked), was: ruleCount(before), changes: differences(before, checked),
    });
    return checked;
  }

  /** A server removed takes its rules with it: one added later under the same name starts with none. */
  function forget(name, by) {
    if (!kept()[name]) return;
    const next = { ...kept() };
    delete next[name];
    store.state.mcpToolRules = next;
    store.save();
    console.log('mcpToolRules: rules removed with their server', { name, by });
  }

  return { get, all, set, forget };
}
