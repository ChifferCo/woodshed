// A session's inbox for an agent outside Woodshed: one that started the session, or wrote to it, with a command line
// sign-in (cliSignIn.mjs), such as the one an MCP connector holds for each client its person connected. The session
// has no way to call such an agent, so what it says to it is kept here until the agent asks.
//
//   woodshed session new|send --inbox       the sign-in that called becomes the session's return address (open)
//   woodshed-session reply --inbox "..."    the session leaves a message for that address (post)
//   woodshed session inbox <id> [--wait]    that same sign-in, and no other, reads them (read), and drops those it
//                                           says it has (confirm)
//
// Who may read is never something a caller names. Each message is kept for the id of the sign-in it was left for, and
// a read gives only those of the sign-in the request's own token proved to be (`authenticate`). Another sign-in of the
// same person's finds nothing, nor does the console's page: publicSession leaves `inbox` out of every answer.
//
// Only the person's own private session has one, never one that has seen production data: it neither posts nor is read.
//
// Kept on the session's record, so it goes with it: `inbox: {to, askedAt, seq, messages: [{n, for, at, text, question}]}`. `to` is
// the last sign-in that asked for it, at `askedAt`. Messages left for an earlier one stay that one's, and none takes the
// address over while the session may still be answering the one before, ended or not. A sign-in that is revoked takes its
// messages and its address with it; `seq` stays, so a number is never used twice.

import { mayStartSessions } from './sessionStarts.mjs';

/** Messages one sign-in may have waiting in one session. */
export const MAX_INBOX = 20;

/** How long a message just typed in may take to show as the session working. */
export const TAKES_UP_MS = 30_000;

/** What the session's agent is told at the end of its first prompt. */
export const STARTED_NOTE = '\n\n[An agent of your person\'s, outside Woodshed, started this session and reads what you leave in its inbox. When you are done, or need an answer from it, run: woodshed-session reply --inbox "<message>" (add --question when you need its answer, then end your turn: the answer comes typed in here).]';
/** The line over a message typed in for such an agent. */
export const SENT_HEAD = '[Message from an agent of your person\'s, outside Woodshed. Answer it with: woodshed-session reply --inbox "<answer>"]\n\n';

const refused = (status, message) => Object.assign(new Error(message), { status, shown: true });

/**
 * @param {{fleet: {sessions: () => object[], find: (id: string) => object|null, setInbox: (session: object, inbox: object|null) => void,
 *            isLocked?: (session: object) => boolean},
 *          cli: {list: (login: string) => {id: string}[], whenEnded?: Function}, now?: () => number}} deps
 */
export function createSessionInbox({ fleet, cli, now = Date.now }) {
  const lives = (session, tokenId) => cli.list(session.owner).some((signIn) => signIn.id === tokenId);
  const closed = (session) => Boolean(session.taintedAt) || Boolean(fleet.isLocked?.(session));

  /** @returns {object}  the session, when it is `login`'s own and may have an inbox; throws the refusal otherwise */
  function own(id, login) {
    const session = fleet.find(id);
    if (!session || !login || session.owner !== login) throw refused(404, 'no private session of yours with that id');
    if (closed(session)) throw refused(409, 'this session has seen production data: what it says is read on the console only');
    if (!mayStartSessions(session)) throw refused(409, 'this session has no inbox: only a private coding session has one');
    return session;
  }

  // Whether the session may still be answering the last sign-in that asked, one that has ended since too: not done with
  // its turn, with a message held or left in its box, or with one typed in too lately to show (`askedAt`, which the
  // fleet moves on as a held message goes in). Its answer must not go to the next sign-in.
  const answering = (session) => Boolean(session.inbox) && (session.state !== 'done' || Boolean(session.pendingMessages?.length)
    || Boolean(session.leftInBox) || now() - Date.parse(session.inbox.askedAt) < TAKES_UP_MS);

  /** The sign-in `tokenId` of `login`'s becomes where the session's replies go. */
  function open(id, { login, tokenId }) {
    const session = own(id, login);
    const same = session.inbox?.to === tokenId;
    if (!same && answering(session)) {
      console.log('sessionInbox: refused, the session may still be answering another sign-in', { id: session.id, token: tokenId, to: session.inbox.to });
      throw refused(409, 'this session may still be answering another agent: wait until it is done with its turn, or send without --inbox');
    }
    fleet.setInbox(session, { seq: 0, messages: [], ...session.inbox, to: tokenId, askedAt: new Date(now()).toISOString() });
    if (!same) console.log('sessionInbox: opened', { id: session.id, login, token: tokenId });
  }

  /** @returns {boolean}  whether a reply of the session's has somewhere to go */
  const has = (session) => Boolean(session.inbox?.to) && !closed(session) && lives(session, session.inbox.to);

  /** A message from the session itself, for its return address. */
  function post(id, { text, question = false }) {
    // As it is now, not as it was when the call came in: a lockdown may have started since.
    const session = fleet.find(id);
    if (!session || closed(session)) throw refused(403, 'this session has seen production data: it sends nothing to an agent outside. Ask your person here');
    if (!has(session)) throw refused(404, 'no agent outside waits on this session: ask your person here, and end your turn');
    const { to, seq, messages } = session.inbox;
    // Those of a sign-in that expired, which nobody can read any more, go now.
    const kept = messages.filter((m) => lives(session, m.for));
    if (kept.filter((m) => m.for === to).length >= MAX_INBOX) throw refused(429, `${MAX_INBOX} messages already wait there unread: ask your person here, and end your turn`);
    const at = new Date(now()).toISOString();
    fleet.setInbox(session, { ...session.inbox, seq: seq + 1, messages: [...kept, { n: seq + 1, for: to, at, text, question }] });
    console.log('sessionInbox: message left', { id: session.id, token: to, n: seq + 1, chars: text.length, question });
    return { at };
  }

  /** @returns {object}  what the sign-in `tokenId` has waiting past `after`, and how the session is doing */
  function read(id, { login, tokenId, after = 0 }) {
    const session = own(id, login);
    const messages = (session.inbox?.messages ?? []).filter((m) => m.for === tokenId && m.n > after)
      .map(({ n, at, text, question }) => ({ n, at, text, question }));
    return { messages, open: session.inbox?.to === tokenId, status: session.status, state: session.state ?? null };
  }

  /** The sign-in `tokenId` has read its messages up to `upTo`: they are dropped, and nobody else's. */
  function confirm(id, { login, tokenId, upTo }) {
    const session = own(id, login);
    const messages = session.inbox?.messages ?? [];
    const left = messages.filter((m) => m.for !== tokenId || m.n > upTo);
    if (left.length !== messages.length) fleet.setInbox(session, { ...session.inbox, messages: left });
    return { confirmed: messages.length - left.length };
  }

  cli.whenEnded?.(({ id: tokenId }) => {
    for (const session of fleet.sessions()) {
      const { inbox } = session;
      if (!inbox || (inbox.to !== tokenId && !inbox.messages.some((m) => m.for === tokenId))) continue;
      const messages = inbox.messages.filter((m) => m.for !== tokenId);
      fleet.setInbox(session, { ...inbox, to: inbox.to === tokenId ? null : inbox.to, messages });
      console.log('sessionInbox: closed, its sign-in ended', { id: session.id, token: tokenId });
    }
  });

  return { open, has, post, read, confirm };
}
