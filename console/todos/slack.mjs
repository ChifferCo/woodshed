// Todos from Slack, and their thread told what became of them (todos.mjs, console/README.md "Todos from Slack").
//
// In: a mention of the bot whose text starts with `todo`, `add a todo` or `remind me to` adds a todo instead of asking
// a question (webhookDispatch.mjs sends it here, not to asks.mjs), and the "Add to Woodshed todos" message shortcut adds
// one for any message. The owner is the GitHub login People links the Slack user to, by a confirmed link, as a question
// spends a person's Claude only on one (slackPeople.mjs); `for @someone` gives it to them. Each person
// must have Todos on (My settings, Display), as the todo routes ask.
// The todo links the thread (a mention) or the message (a shortcut), with `source: {kind: 'slack', url}`.
//
// Out: a todo with a link to a thread in this console's own workspace hears in that thread when it is handed over and
// when it is done, by its title alone: its notes never go to a channel. Someone handed a todo gets a direct message
// with the note, in whichever workspace it came from. Everything here is best effort: a post Slack refuses changes
// nothing on the todo, and is logged.

import { parseLink } from './links.mjs';
import { linkQueryString } from '../sessions.mjs';
import { plainText } from '../slack.mjs';
import { questionText } from '../asks.mjs';
import logins from '../public/logins.cjs';

const { sameLogin } = logins;

// The callback id of the message shortcut, in the manifest the Slack card makes (slackSetup.mjs).
export const TODO_SHORTCUT = 'woodshed_todo';
const TITLE_CHARS = 200;
const EVENTS_KEPT = 200;
const WORKSPACE_RECHECK_MS = 3_600_000;
// The same sentence a question gets (asks.mjs), for a guest, a bot or someone from another organization.
export const NOT_A_MEMBER = 'I only answer questions from people in the company\'s Slack workspace.';
const NOT_LINKED = 'I don\'t know who you are on GitHub yet: an admin links your Slack account on the console\'s People page (or you confirm it on My settings), then try again.';

const COMMAND_RE = /^(?:add\s+a\s+todo|remind\s+me\s+to|todo)(?=$|[\s:,.-])[\s:,.-]*/i;
// `for <@U123>` (a Slack user) or `for @handle` (a GitHub login).
const FOR_RE = /^for\s+(?:<@([UW][A-Z0-9]+)(?:\|[^>]*)?>|@([A-Za-z0-9-]{1,39}))(?=$|[\s:,.-])[\s:,.-]*/i;

/**
 * Reads a mention's text as a todo command.
 * @param {string} text  the mention as Slack sent it, the bot's own mention first
 * @returns {{title: string, for: {slackId: string}|{login: string}|null}|null}  null when it is not one
 */
export function todoCommand(text) {
  const rest = questionText(text);
  const command = COMMAND_RE.exec(rest);
  if (!command) return null;
  let title = rest.slice(command[0].length);
  let forWho = null;
  const named = FOR_RE.exec(title);
  if (named) {
    forWho = named[1] ? { slackId: named[1] } : { login: named[2] };
    title = title.slice(named[0].length);
  }
  return { title: title.trim(), for: forWho };
}

/**
 * A Slack message's text as a todo's title: its first line, with Slack's markup read back into words.
 * @param {string} text
 * @param {(slackId: string) => string|null} [nameOf]  a Slack user's name, for a mention in the text
 */
export function titleFromSlack(text, nameOf = () => null) {
  const words = String(text ?? '')
    .replace(/<@([UW][A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id, label) => `@${label || nameOf(id) || 'someone'}`)
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, '#$1')
    .replace(/<#[CG][A-Z0-9]+>/g, '#channel')
    .replace(/<!(?:subteam\^[A-Z0-9]+\|)?([^>|]+)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<((?:https?|mailto):[^>|]+)\|([^>]*)>/g, '$2')
    .replace(/<((?:https?|mailto):[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const line = words.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
}

/**
 * @param {{todos: ReturnType<import('./todos.mjs').createTodos>, slack: object, store: {state: object, save: () => void},
 *          slackPeople: {askerFor: (slackId: string) => {login: string, confirmed: boolean}|null, slackUserFor: (login: string) => string|null},
 *          isMember?: (login: string) => boolean, spellingOf?: (login: string) => string|null, publicUrl?: string,
 *          linkQuery?: object|null, todosOn?: (login: string) => boolean, now?: () => number}} deps
 *   `slack` is slack.mjs's (reply, dm, person, thread, permalink, ephemeral, identify); `isMember` says who is on the
 *   console's People list (everyone where it keeps none); `spellingOf` gives a login as People spells it, the spelling
 *   its person signs in with: the store compares owners exactly, while Slack links keep lowercase handles and a typed
 *   `@Login` keeps whatever case it was typed in; `todosOn` is each person's Todos switch on My settings
 *   (viewPrefs.mjs), which the asker and whoever a todo is for must have on
 */
export function createTodoSlack({ todos, slack, store, slackPeople, isMember = () => true, spellingOf = () => null, todosOn = () => true, publicUrl = '', linkQuery = null, now = Date.now }) {
  const spelled = (login) => spellingOf(login) ?? login;
  const handling = new Set();
  let workspace = { domain: null, readAt: 0 };

  function seen(eventId) {
    return Boolean(eventId) && (handling.has(eventId) || (store.state.slackTodoEvents ?? []).includes(eventId));
  }

  function markHandled(eventId) {
    if (!eventId || (store.state.slackTodoEvents ?? []).includes(eventId)) return;
    store.state.slackTodoEvents = [...(store.state.slackTodoEvents ?? []), eventId].slice(-EVENTS_KEPT);
    store.save();
  }

  /** The console opened on a todo: any page opens its drawer on `?todo=<id>` (public/todos.js). */
  function todoUrl(id) {
    const query = new URLSearchParams(linkQueryString(linkQuery));
    query.set('todo', id);
    return publicUrl ? `${publicUrl}/?${query}` : null;
  }

  const nameOf = (slackId) => store.state.slackPeople?.[`slack:${slackId}`] ?? null;

  /** The workspace the bot's token is in, as its domain (`acme` of acme.slack.com), from `auth.test`. */
  async function ownWorkspace() {
    if (workspace.domain && now() - workspace.readAt < WORKSPACE_RECHECK_MS) return workspace.domain;
    try {
      const who = await slack.identify();
      const domain = who?.ok ? /^https:\/\/([a-z0-9-]+)\.slack\.com\/?$/.exec(who.url ?? '')?.[1] ?? null : null;
      if (domain) workspace = { domain, readAt: now() };
      else console.warn('todoSlack: the bot\'s workspace not read', { error: who?.ok === false ? who.error : who ? 'no workspace URL' : 'no bot token yet' });
    } catch (err) {
      console.warn('todoSlack: the bot\'s workspace not read', { error: String(err?.message ?? err).split('\n')[0] });
    }
    return workspace.domain;
  }

  /**
   * Who a Slack user is on the console: a full member of the workspace, linked to a GitHub login by a confirmed link,
   * on the People list.
   * @returns {Promise<{login: string}|{refused: string, why: string}>}
   */
  async function personFor(user, team) {
    const who = await slack.person(user);
    const notMember = !who ? 'someone Slack would not say anything about'
      : !who.member ? 'not a full member of the workspace'
        : team && who.team && who.team !== team ? 'from another workspace' : null;
    if (notMember) return { refused: NOT_A_MEMBER, why: `the asker is ${notMember}` };
    const asker = slackPeople.askerFor(user);
    if (!asker) return { refused: NOT_LINKED, why: 'the asker is not linked to a GitHub account on People' };
    if (!asker.confirmed) return { refused: NOT_LINKED, why: 'the asker\'s Slack link is not confirmed' };
    if (!isMember(asker.login)) return { refused: 'You are not on this console\'s People list: ask an admin to add you, then try again.', why: 'the asker is not on People' };
    const login = spelled(asker.login);
    // The same words the todo routes answer with (todos/api.mjs).
    if (!todosOn(login)) return { refused: 'Todos are off for you: turn them on in My settings.', why: 'the asker has Todos off' };
    return { login };
  }

  /** @returns {{owner: string}|{refused: string, why: string}} */
  function ownerFor(forWho, asker) {
    if (!forWho) return { owner: asker };
    const found = namedOwner(forWho);
    if (found.refused) return found;
    if (!todosOn(found.owner)) return { refused: `@${found.owner} has Todos off: they turn them on in My settings.`, why: 'the person named has Todos off' };
    return found;
  }

  function namedOwner(forWho) {
    if (forWho.slackId) {
      const named = slackPeople.askerFor(forWho.slackId);
      if (!named?.confirmed) return { refused: 'I don\'t know who that is on GitHub: their Slack account is not linked on People. Name their GitHub login instead, as `for @their-login`.', why: 'the person named is not linked on People' };
      if (!isMember(named.login)) return { refused: `@${named.login} is not on this console's People list.`, why: 'the person named is not on People' };
      return { owner: spelled(named.login) };
    }
    if (!isMember(forWho.login)) return { refused: `@${forWho.login} is not on this console's People list.`, why: 'the person named is not on People' };
    return { owner: spelled(forWho.login) };
  }

  async function linkTo(channel, ts, threadTs = null) {
    try {
      const url = await slack.permalink({ channel, ts });
      if (url) return parseLink(url).kind === 'slack' ? url : null;
    } catch (err) {
      console.warn('todoSlack: permalink not read', { channel, message: String(err?.message ?? err).split('\n')[0] });
    }
    // Built from the workspace, as Slack's own links are, when Slack would not give one.
    const domain = await ownWorkspace();
    // A reply's link names its thread, as Slack's own do, so the thread is where the todo's news goes.
    const thread = threadTs && threadTs !== ts ? `?thread_ts=${threadTs}&cid=${channel}` : '';
    return domain ? `https://${domain}.slack.com/archives/${channel}/p${ts.replace('.', '')}${thread}` : null;
  }

  /**
   * The thread's first message, for a todo named by nothing after the command.
   * @returns {Promise<{text: string}|{error: string}>}  `error`: Slack's refusal, or that it was not reached
   */
  async function parentText({ channel, threadTs }) {
    try {
      const read = await slack.thread({ channel, threadTs, before: threadTs, inclusive: true });
      if (read.error) return { error: read.error };
      return { text: read.messages?.find((m) => m.ts === threadTs)?.text ?? '' };
    } catch (err) {
      return { error: String(err?.message ?? err).split('\n')[0] };
    }
  }

  function added(owner, asker, title, id) {
    const url = todoUrl(id);
    const where = owner === asker ? 'your' : `@${owner}'s`;
    return `Added to ${where} todos: ${plainText(title)}${url ? ` · [Open it in Woodshed](${url})` : ''}`;
  }

  /**
   * `@woodshed todo …` in a thread.
   * @param {{eventId?: string, team?: string|null, channel: string, user: string, ts: string, threadTs: string|null, text: string}} mention
   * @returns {Promise<{outcome: 'todo'|'ignored'|'duplicate', reason?: string}>}
   */
  async function fromMention(mention) {
    return once(mention.eventId, () => mentionNew(mention));
  }

  async function mentionNew({ eventId = null, team = null, channel, user, ts, threadTs, text }) {
    const thread = threadTs ?? ts;
    const answer = (markdown) => slack.reply({ channel, threadTs: thread, markdown });
    const command = todoCommand(text);
    if (!command) return { outcome: 'ignored', reason: 'not a todo' };
    const person = await personFor(user, team);
    if (person.refused) {
      await answer(person.refused);
      console.log('asks: todo refused', { channel, user, why: person.why, from: 'mention' });
      return { outcome: 'ignored', reason: `refused: ${person.why}` };
    }
    const owner = ownerFor(command.for, person.login);
    if (owner.refused) {
      await answer(owner.refused);
      console.log('asks: todo refused', { channel, user, why: owner.why, from: 'mention' });
      return { outcome: 'ignored', reason: `refused: ${owner.why}` };
    }
    let title = titleFromSlack(command.title, nameOf);
    if (!title && threadTs) {
      const parent = await parentText({ channel, threadTs });
      if (parent.error) {
        await answer('I could not read this thread\'s first message to name the todo: say what it is after `todo`.');
        console.warn('asks: todo refused', { channel, user, why: 'the thread\'s first message was not read', error: parent.error, from: 'mention' });
        return { outcome: 'ignored', reason: 'refused: the thread\'s first message was not read' };
      }
      title = titleFromSlack(parent.text, nameOf);
    }
    if (!title) {
      await answer('Say what the todo is after `todo`, or mention me in the thread it is about.');
      console.log('asks: todo refused', { channel, user, why: 'no title', from: 'mention' });
      return { outcome: 'ignored', reason: 'refused: nothing to name the todo' };
    }
    const url = await linkTo(channel, thread);
    return addTodo({ eventId, by: person.login, owner: owner.owner, title, url, from: 'mention', channel, user, tell: answer });
  }

  /**
   * The "Add to Woodshed todos" message shortcut.
   * @param {{eventId?: string, team?: string|null, channel: string, user: string, ts: string, threadTs?: string|null,
   *          text?: string, responseUrl?: string|null}} shortcut
   */
  async function fromShortcut(shortcut) {
    return once(shortcut.eventId, () => shortcutNew(shortcut));
  }

  async function shortcutNew({ eventId = null, team = null, channel, user, ts, threadTs = null, text = '', responseUrl = null }) {
    const answer = (markdown) => slack.ephemeral({ responseUrl, channel, user, markdown });
    const person = await personFor(user, team);
    if (person.refused) {
      await answer(person.refused);
      console.log('asks: todo refused', { channel, user, why: person.why, from: 'shortcut' });
      return { outcome: 'ignored', reason: `refused: ${person.why}` };
    }
    const title = titleFromSlack(text, nameOf) || 'Follow up on a Slack message';
    const url = await linkTo(channel, ts, threadTs);
    return addTodo({ eventId, by: person.login, owner: person.login, title, url, from: 'shortcut', channel, user, tell: answer });
  }

  async function addTodo({ eventId, by, owner, title, url, from, channel, user, tell }) {
    let todo;
    try {
      todo = todos.add({ by, owner, title, links: url ? [url] : [], source: url ? { kind: 'slack', url } : { kind: 'slack' } });
    } catch (err) {
      if (!err.shown) throw err;
      await tell(`Not added: ${plainText(err.message)}.`);
      console.log('asks: todo refused', { channel, user, why: err.message, from });
      return { outcome: 'ignored', reason: `refused: ${err.message}` };
    }
    // Kept as handled before Slack is told: a reply that fails must not have the queue add the todo again.
    markHandled(eventId);
    console.log('asks: todo added from Slack', { id: todo.id, by, owner, from, linked: Boolean(url) });
    try {
      await tell(added(owner, by, todo.title, todo.id));
    } catch (err) {
      console.warn('asks: todo added, Slack not told', { id: todo.id, from, error: String(err?.message ?? err).split('\n')[0] });
    }
    return { outcome: 'todo', todoId: todo.id, reason: `added to @${owner}'s todos` };
  }

  async function once(eventId, work) {
    if (seen(eventId)) {
      console.log('asks: Slack event already handled', { eventId });
      return { outcome: 'duplicate', reason: 'Slack sent this event again' };
    }
    if (eventId) handling.add(eventId);
    try {
      const result = await work();
      markHandled(eventId);
      return result;
    } finally {
      handling.delete(eventId);
    }
  }

  /**
   * The Slack thread a todo came from: its source's while the todo still links it, else its first Slack link's. A link
   * someone removed is no longer somewhere to post, even when the todo came from it.
   */
  function threadOf(todo) {
    const linked = (todo.links ?? []).map((l) => l.url).filter(Boolean);
    const links = linked.includes(todo.source?.url) ? [todo.source.url, ...linked] : linked;
    for (const url of links) {
      try {
        const link = parseLink(url);
        if (link.kind === 'slack') return { url: link.url, ...link.ref };
      } catch { /* a link that no longer parses is skipped */ }
    }
    return null;
  }

  async function threadIfOwn(todo) {
    const thread = threadOf(todo);
    if (!thread) return null;
    const own = await ownWorkspace();
    if (!own || thread.workspace !== own) {
      console.log('todoSlack: not posted, the thread is not in this console\'s workspace', { id: todo.id, known: Boolean(own) });
      return null;
    }
    return thread;
  }

  async function replyInThread(todo, thread, markdown, what) {
    try {
      const posted = await slack.reply({ channel: thread.channel, threadTs: thread.threadTs, markdown });
      if (posted) console.log('todoSlack: replied in the thread', { id: todo.id, what, channel: thread.channel });
      else console.warn('todoSlack: not posted', { id: todo.id, what, error: 'Slack refused it (slack: call refused says why)' });
    } catch (err) {
      console.warn('todoSlack: not posted', { id: todo.id, what, error: String(err?.message ?? err).split('\n')[0] });
    }
  }

  const who = (login) => (login ? `@${login}` : 'Woodshed');

  async function onHandedOver({ todo, by, to, note }) {
    const title = plainText(todo.title);
    const thread = await threadIfOwn(todo);
    if (thread) {
      await replyInThread(todo, thread, `${who(by)} handed ${title} to @${to}`, 'handed over');
    }
    if (!to || to === by) return;
    // Only a link that is confirmed and theirs alone: an email match can point at someone the work email was given to
    // since, who must not read the todo or its note.
    const user = slackPeople.slackUserFor(to);
    const linked = user ? slackPeople.askerFor(user) : null;
    if (!user || !linked?.confirmed || !sameLogin(linked.login, to)) {
      console.log('todoSlack: no direct message, the new owner has no confirmed Slack link', { id: todo.id, to, linked: Boolean(user) });
      return;
    }
    const url = todoUrl(todo.id);
    const markdown = [
      `${who(by)} handed you a todo: ${title}`,
      note ? `> ${plainText(note).replace(/\n/g, '\n> ')}` : null,
      thread ? `[The Slack thread it came from](${thread.url})` : null,
      url ? `[Open it in Woodshed](${url})` : null,
    ].filter(Boolean).join('\n');
    try {
      const sent = await slack.dm({ user, markdown });
      if (sent) console.log('todoSlack: new owner told', { id: todo.id, to });
      else console.warn('todoSlack: not posted', { id: todo.id, what: 'direct message', error: 'Slack refused it (slack: call refused says why)' });
    } catch (err) {
      console.warn('todoSlack: not posted', { id: todo.id, what: 'direct message', error: String(err?.message ?? err).split('\n')[0] });
    }
  }

  async function onDone({ todo, by, why }) {
    const thread = await threadIfOwn(todo);
    if (!thread) return;
    const title = plainText(todo.title);
    const line = by ? `✓ Done. @${by} finished ${title}` : `✓ Done. ${title}${why ? `: ${plainText(why)}` : ''}`;
    await replyInThread(todo, thread, line, 'done');
  }

  /** Listens to the store. @returns {() => void}  stops listening */
  function start() {
    return todos.subscribe((event) => {
      const work = event.kind === 'handedOver' ? onHandedOver(event) : event.kind === 'done' ? onDone(event) : null;
      work?.catch((err) => console.warn('todoSlack: not posted', { id: event.todo?.id, what: event.kind, error: String(err?.message ?? err).split('\n')[0] }));
    });
  }

  return { fromMention, fromShortcut, start, isCommand: (text) => Boolean(todoCommand(text)), todoUrl };
}
