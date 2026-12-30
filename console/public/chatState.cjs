// What Chat does, with no page in it: whether the agent works or waits on its person, what the line over the composer
// says, which rows the thread holds and how each stands, what became of a message sent, how often to read. chat.js draws
// it and holds the timers, the reads and the focus; another client of the console draws the same on its own screen. A
// rule about Chat goes here, so every client follows it; how it looks goes in chat.js.
//
// One file for the page (a script that sets `WoodshedChatState`) and for anything that imports it (required), as
// chatThread.cjs is, which reads the conversation itself.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./chatThread.cjs'));
  else root.WoodshedChatState = factory(root.WoodshedChatThread);
})(typeof globalThis === 'undefined' ? this : globalThis, function (T) {
  'use strict';

  // How often the thread is read while the agent works or a message waits to show, and otherwise. A read of a record
  // that has not changed is a stat in the session (`since`).
  const FAST_MS = 1500;
  const SLOW_MS = 5000;
  // The entries one read asks for.
  const LIMIT = 300;
  // A read of the thread, or of what the pane asks, that has not answered in this long is given up and asked again: a
  // connection that went dead under it (a laptop waking, a phone changing networks, a console far from the person)
  // otherwise leaves the read waiting for good, and every read after it behind it.
  const READ_TIMEOUT_MS = 30_000;
  // An answer to a question or an approval, which the session types into the agent's screen.
  const ANSWER_TIMEOUT_MS = 20_000;
  // How stale the console's state can be: it reads each session every few seconds. Past it the state is believed.
  const STATE_LAG_MS = 15_000;

  /** @returns {boolean}  not running: the conversation the console kept at its last save, with nothing to send to */
  function isEnded(session) {
    return Boolean(session) && session.status !== 'running';
  }

  /** @returns {boolean}  the record ends on a question the agent asked and has no answer to yet */
  function isAsking(record) {
    const last = T.items(record?.entries ?? []).pop();
    return last?.kind === 'ask' && !last.answered && !last.declined;
  }

  /**
   * The question the agent asked, followed until the console's state can be believed again. Once answered, the record
   * says so before the console reads the agent anew, and its state still says Needs you for the question. Called with
   * each read of the record and of the session, and kept by the client for isWorking, statusLine and threadRows.
   *
   * The state is believed once it moved on from the question's Needs you, or at the second `checkedAt` newer than the
   * one the session had when its answer was seen: the first may be of a read asked for before the answer. Never by
   * comparing a `checkedAt` with this clock or the record's, which are other machines'.
   * @param {{session: object, record?: object|null, asked?: object|null}} o  `record`: as just read, or null when only
   *   the session was (one kept from an earlier look may hold a question answered long ago); `asked`: what this
   *   answered last
   * @returns {{id: string, key: string, openAt: number, needs: boolean, answeredAt: number|null, checkedAt?: string|null,
   *   reads?: number}|null}  null when no question matters to the state; `openAt` when a read last held it open, `needs`
   *   whether the console said Needs you then, `answeredAt` null while it is open
   */
  function askedAfter({ session, record = null, asked = null }, now = Date.now()) {
    if (isEnded(session)) return null;
    const needs = session.state === 'needs-you';
    const list = T.items(record?.entries ?? []);
    if (isAsking(record)) return { id: session.id, key: list.pop().key, openAt: now, needs, answeredAt: null };
    if (asked?.id !== session.id) return null;
    const checkedAt = session.checkedAt ?? null;
    if (asked.answeredAt === null) {
      // Needs you seen while the question was open is the question's. Kept as it moves on: the answer may be read later.
      if (!record) return needs && !asked.needs ? { ...asked, needs } : asked;
      const item = list.find((i) => i.kind === 'ask' && i.key === asked.key);
      if (!item || item.declined) return null;
      if (!item.answered) return asked;
      // Moved on already, or not looked at for so long that the answer may be old (another tab, a hidden page): the
      // state is the agent's own.
      if ((asked.needs && !needs) || now - asked.openAt >= STATE_LAG_MS) return null;
      return { ...asked, needs, answeredAt: now, checkedAt, reads: 0 };
    }
    if ((asked.needs && !needs) || now - asked.answeredAt >= STATE_LAG_MS) return null;
    // Two of the console's own times, both ISO: a list that arrives late, older than one seen, counts for nothing.
    if (checkedAt === null || (asked.checkedAt !== null && checkedAt <= asked.checkedAt)) return asked;
    return asked.reads === 0 ? { ...asked, needs, checkedAt, reads: 1 } : null;
  }

  /** @returns {boolean}  Needs you is still the question just answered, as far as anyone knows: no approval was read */
  function isAnswerNew({ session, asked, prompt }, now) {
    return Boolean(asked) && asked.id === session?.id && asked.answeredAt !== null && now - asked.answeredAt < STATE_LAG_MS
      && prompt?.kind !== 'approval';
  }

  /**
   * Working: as the console last read the agent, or as its record says, whichever knew first. A record that ends on
   * claude's open question is a turn waiting on the person, whatever its hooks said last.
   * @param {{session: object|null, record: object|null, settledAt: number, asked?: object|null, prompt?: object|null}} o
   *   `settledAt` from settledAfter; `asked` from askedAfter, for a question just answered to read as Working; `prompt`
   *   as statusLine takes it, for an approval to read as waiting all the same
   * @returns {boolean}
   */
  function isWorking({ session, record, settledAt, asked = null, prompt = null }, now = Date.now()) {
    if (isEnded(session) || T.endedByStop(record) || isAsking(record)) return false;
    if (session?.state === 'needs-you') return isAnswerNew({ session, asked, prompt }, now);
    return session?.state === 'working' || T.midTurn(record, settledAt);
  }

  /**
   * When the console last said the agent was not working: the record can say a turn runs only if written after it.
   * @param {{was: object|null, session: object, settledAt?: number}} o  `was`: the same session as last read, or null
   *   for one just shown
   * @returns {number}
   */
  function settledAfter({ was, session, settledAt = 0 }, now = Date.now()) {
    if (!was) return session.state === 'working' ? 0 : now - STATE_LAG_MS;
    return was.state !== session.state && session.state !== 'working' ? now : settledAt;
  }

  /** @returns {number}  how long until the thread is read again, in ms */
  function readEvery({ working, pending }) {
    return working || pending.length > 0 ? FAST_MS : SLOW_MS;
  }

  /**
   * A message as it is sent, for the thread to show until the record holds it.
   * `after`: the last message of the person's in the record now, by the session's clock; only a later one can be this
   * one arriving. Unknown while the record was never read. `id`: the client's own, which the console gives back once it
   * sends a message it held. From a kept copy not read again yet (`current` false), `stale`: the same words sent from
   * elsewhere since must also be recent to read as this one (chatThread.cjs, stillPending).
   */
  function newMessage({ id, text, record, current }, now = Date.now()) {
    return { id, text, sentAt: now, state: 'sending', ...(record && { after: T.lastUserAt(record.entries), ...(!current && { stale: true }) }) };
  }

  /**
   * What became of a message, by the console's answer or the send's failure.
   * @param {{answer?: object|null, err?: any}} o
   * @returns {{change: object|null, putBack: boolean, toast: string|null}}  `change`: what to set on the message, or
   *   null when it leaves the thread, never sent; `putBack`: its text goes back in the box, to send again
   */
  function sendOutcome({ answer = null, err = null }, now = Date.now()) {
    if (!err) {
      // Held by the console while the agent is busy: nothing has reached it yet, and the bubble says so until the
      // agent's record holds it.
      // An answer that could not be read says neither: it waits as a held one does, never let go before the record or
      // the console says what became of it.
      const state = answer?.ok !== true ? 'unconfirmed' : answer.held ? 'held' : answer.unknown ? 'unknown' : 'sent';
      return { change: { state, ...(answer?.unknown && { deliveredAt: now }) }, putBack: false, toast: null };
    }
    // No answer from the console (none in time, the connection lost, a reply cut off or not the console's): it may
    // have gone in, so it is not put back to send again, which could type it twice. The bubble says so, for the
    // agent's record to settle.
    // Unconfirmed: if the console holds it, the next read of the session says so, and it waits as held (reconcile).
    if (!T.consoleRefused(err)) {
      return { change: { state: 'unconfirmed' }, putBack: false, toast: 'No answer: it may have gone in, or wait to. Check the thread before sending it again' };
    }
    // Back in the box, to send again, unless it is in the agent's box already (a prompt came up as it went in):
    // sending it again would type it twice.
    return { change: null, putBack: !err.typed, toast: `Not sent: ${err.message}` };
  }

  /**
   * What the pane asks, as a read of it (GET …/prompt) says, past what the person just answered.
   * @param {object|null} next  the read's prompt
   * @param {{prompt: string}|null} answered  the one last answered from here, `prompt` its JSON
   * @returns {{prompt: object|null, answered: object|null}}
   */
  function promptAfterRead(next, answered) {
    if (!next) return { prompt: null, answered };
    // The prompt just answered, still on the screen as the keys land: it is not asked again.
    if (answered && JSON.stringify(next) === answered.prompt) return { prompt: null, answered };
    return { prompt: next, answered: null };
  }

  /**
   * The record once a read back from `before` (Load earlier messages) answered.
   * @returns {{record: object, said: string|null}}  `said`: what came of it, for a screen reader
   */
  function afterEarlier(record, before, answer) {
    // A statusd from before `before`, which answered the newest entries instead, or a copy that kept no more: the
    // note stays, with no button.
    if (answer?.earlier !== true || answer.earlierKept === false) return { record: { ...record, noEarlier: true }, said: null };
    // Nothing found in as far as one read goes back, with more before it (a long stretch the record shows nothing
    // of): another click would read the same, so the button goes.
    if (!answer.entries?.length && answer.partial) return { record: { ...record, noEarlier: true }, said: 'No earlier messages could be read' };
    if (record.entries[0]?.id !== before) return { record, said: null };
    const { record: next, added } = T.withEarlier(record, answer);
    return { record: next, said: added ? `Loaded ${added} earlier message${added === 1 ? '' : 's'}` : 'No earlier messages' };
  }

  /**
   * The line over the composer.
   * @param {object} o
   * @param {object} o.session
   * @param {object|null} o.record
   * @param {boolean} o.current  the record was read since the conversation was shown: a kept copy may hold an older plan
   * @param {boolean} [o.unread]  the record could not be read
   * @param {object|null|undefined} o.prompt  what the pane asks: undefined while not read, null when it shows nothing
   *   that can be answered from here
   * @param {'approve'|'deny'|null} o.answered  the approval answered from here while the console still says Needs you
   * @param {object[]} o.pending
   * @param {number} o.settledAt
   * @param {object|null} [o.asked]  from askedAfter: without it, a question just answered reads as `reading` or
   *   `terminal` until the console's next read of the agent
   * @returns {{kind: 'ended'|'reading'|'question'|'question-in-terminal'|'terminal'|'exited'|'box'|'idle'}
   *   | {kind: 'answered', decision: string} | {kind: 'working', since: number|null, doing: string|null}
   *   | {kind: 'approval', prompt: object, asks: string, lines: string[], whole: boolean}}  `whole` false: too long to
   *   show, so it is answered where all of it can be read
   */
  function statusLine({ session, record, current, unread = false, prompt, answered, pending, settledAt, asked = null }, now = Date.now()) {
    if (isEnded(session)) return { kind: 'ended' };
    const { state } = session;
    const asking = isAsking(record);
    const list = () => T.items(record?.entries ?? []);
    if (asking) return { kind: T.canAnswer(list().pop()) ? 'question' : 'question-in-terminal' };
    const working = isWorking({ session, record, settledAt, asked, prompt }, now);
    if (state === 'needs-you' && (answered || !working)) {
      // Answered from here: the agent has it, and the console's state follows a few seconds later.
      if (answered) return { kind: 'answered', decision: answered };
      // Not read yet: the pane is being asked what it shows, which takes one call.
      // A plan approval is answered from the plan in the thread: until the record is read, it is still being read (a
      // record that cannot be read leaves it to the terminal, below).
      // A copy kept from an earlier look (not `current` yet) may not hold the plan either.
      if (prompt === undefined || (prompt?.plan && (!record || !current) && !unread)) return { kind: 'reading' };
      if (prompt?.kind !== 'approval') return { kind: 'terminal' };
      // A plan the thread does not show whole (cut, or not in the record read) is answered where it can be read.
      // Nor one shown from a copy kept from an earlier look that could not be read again since: the plan may be another.
      const whole = prompt.complete !== false && !(prompt.plan && (!current || !T.planShownWhole(list())));
      return { kind: 'approval', prompt, ...T.approvalText(prompt), whole };
    }
    if (working) return { kind: 'working', since: T.turnSince(record?.entries ?? [], pending), doing: T.doingNow(list()) };
    // Still `working` to the console and not here: the record has the person's Stop a moment before the console does.
    if (state && !['done', 'starting', 'working'].includes(state)) return { kind: 'exited' };
    // Text waits in the agent's box, unsent: a draft in its terminal, or a message a prompt cut off. Messages from
    // here wait behind it.
    if (session.boxText) return { kind: 'box' };
    return { kind: 'idle' };
  }

  /**
   * The thread, oldest first, as rows to draw. Each has a `key` that stays its own from read to read, and `at`, when it
   * was written, in ms, or null.
   * @param {{session: object, record: object, pending: object[], settledAt: number, asked?: object|null,
   *   prompt?: object|null}} o  `pending`: what still waits (chatThread.cjs, stillPending); `asked`, `prompt`: as
   *   isWorking takes them
   * @returns {object[]}  by `kind`: earlier {can}, empty {why: 'ended'|'no-record'|'none'}, day {text}, user {item},
   *   from {item, from} (another session's message), assistant {item}, note {item}, plan {item, said}, ask {item, open},
   *   work {item, live}, changes {changes, live}, pending {message}
   */
  function threadRows({ session, record, pending, settledAt, asked = null, prompt = null }, now = Date.now()) {
    const rows = [];
    const list = T.items(record.entries);
    const ended = isEnded(session);
    if (record.partial) rows.push({ kind: 'earlier', key: 'earlier', at: null, can: T.canLoadEarlier(record, ended) });
    if (!list.length && !pending.length) {
      // The agent is at work, and there is no record of it to read: said so, rather than an empty thread.
      const why = ended ? 'ended' : record.writtenAt === null && (session.state === 'working' || session.state === 'needs-you') ? 'no-record' : 'none';
      rows.push({ kind: 'empty', key: 'empty', at: null, why });
    }
    const working = isWorking({ session, record, settledAt, asked, prompt }, now);
    const changes = T.turnChanges(list);
    // The turn still running: everything after the person's last message.
    const lastTurn = list.findLastIndex((item) => item.kind === 'user');
    // When each item was written: a line where the thread moves on a day, or after a pause of over half an hour.
    let prevAt = null;
    list.forEach((item, i) => {
      const last = i === list.length - 1;
      const written = Date.parse(item.at ?? '');
      const at = Number.isNaN(written) ? null : written;
      if (T.needsDivider(prevAt, written)) rows.push({ kind: 'day', key: `day:${at}`, at, text: T.dayLabel(at, now) });
      if (at !== null) prevAt = at;
      const row = { key: item.key, at, item };
      const from = item.kind === 'user' ? T.sessionMessage(item.text) : null;
      if (from) rows.push({ kind: 'from', ...row, from });
      else if (item.kind === 'plan') rows.push({ kind: 'plan', ...row, said: item.answered ? 'Approved' : item.declined || ended ? 'Not approved' : 'Waiting for your approval' });
      else if (item.kind === 'ask') rows.push({ kind: 'ask', ...row, open: !ended && last });
      else if (item.kind === 'work') {
        rows.push({ kind: 'work', ...row, live: working && last });
        const changed = changes.get(item.key);
        if (changed) rows.push({ kind: 'changes', key: `changes:${item.key}`, at: null, changes: changed, live: working && i > lastTurn });
      } else rows.push({ kind: item.kind, ...row });
    });
    for (const message of pending) rows.push({ kind: 'pending', key: `pending:${message.id ?? message.text}`, at: null, message });
    return rows;
  }

  /**
   * How a question's card stands, in words.
   * @param {object} item
   * @param {{ended: boolean, sent?: {state: string}, agent: string}} o  `sent`: where the person's answers stand
   */
  function askWords(item, { ended, sent, agent }) {
    if (item.answered) return 'Answered';
    if (item.declined || ended) return 'Not answered';
    if (sent?.state === 'sending') return 'Sending your answers…';
    return sent?.state === 'sent' ? `Sent, waiting for ${agent}` : 'Waiting for your answer';
  }

  return { FAST_MS, SLOW_MS, LIMIT, READ_TIMEOUT_MS, ANSWER_TIMEOUT_MS, STATE_LAG_MS, isEnded, isAsking, askedAfter, isWorking, settledAfter, readEvery, newMessage, sendOutcome, promptAfterRead, afterEarlier, statusLine, threadRows, askWords };
});
