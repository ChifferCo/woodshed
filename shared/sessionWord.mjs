// What the console's page shows a session as, in a key and a word (stateOf), for the command line's list, get and watch
// (cli/sessions.mjs) and for the list's state filters (sessionFilter.mjs), which the console applies: one rule, so a
// filter asks for what the list says. `printable` makes the console's text safe for a terminal.

import agents from './agents.cjs';

const { AGENT_IDS } = agents;
const LIVE = new Set(['queued', 'starting', 'running', 'stopping']);

// What a console says reaches a terminal: never a control character or a direction override, which could move the
// cursor, retitle the window or make one id read as another. Other text, accents and all, is kept.
// eslint-disable-next-line no-control-regex
export const UNPRINTABLE_RE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;
export function printable(text, most = 200) {
  if (text === null || text === undefined) return null;
  return String(text).replace(UNPRINTABLE_RE, ' ').slice(0, most);
}

/**
 * What the console's page shows a session as (console/public/common.js, displayStatus), as a key and a word.
 * @returns {{key: string, word: string}}
 */
export function stateOf(s) {
  const agent = AGENT_IDS.includes(s.options?.agent) ? s.options.agent : 'claude';
  // Out of memory, or not answering (console/memoryNotice.mjs): said over whatever its agent last showed.
  const memoryWord = typeof s.memory?.word === 'string' ? printable(s.memory.word, 30) : null;
  if (s.status === 'running') {
    if (memoryWord) return { key: 'needs-you', word: memoryWord };
    if (s.state === 'needs-you') return { key: 'needs-you', word: 'needs you' };
    // Done with its turn on a question: one it asked the session that started it (woodshed-session reply --question), or
    // the one its last message leaves with it. It waits for its person's answer, so it is not done.
    if (s.state === 'done' && (s.askedAt || s.asks)) return { key: 'needs-you', word: 'asked a question' };
    if (s.state === 'working') return { key: 'working', word: 'working' };
    if (s.state === 'done' && s.slackWaiting) return { key: 'review', word: 'in review' };
    // Done with its turn while a background shell waits on a job (a test run, a CI poll, a deploy): it needs nobody yet.
    if (s.state === 'done' && s.shells > 0) return { key: 'job', word: 'waiting on a job' };
    if (s.state === 'done') return { key: 'done', word: 'done' };
    if (s.state === 'starting') return { key: 'starting', word: 'starting' };
    return { key: 'idle', word: `${agent} exited` };
  }
  if (!LIVE.has(s.status) && s.memory?.kind === 'container') return { key: 'failed', word: memoryWord ?? 'out of memory' };
  if (!LIVE.has(s.status) && s.kept && !s.owner) {
    if (s.prClosedAt) return { key: 'merged', word: s.prMerged ? 'merged' : 'closed' };
    if (s.status === 'failed') return { key: 'failed', word: 'failed' };
    if (s.slackPostedAt) return { key: 'finished', word: 'finished' };
    return { key: 'paused', word: s.stoppedBy ? 'stopped' : 'paused' };
  }
  if (s.status === 'queued' && s.owner) return { key: 'queued', word: 'waiting' };
  if (s.status === 'failed' || (s.owner && s.stopReason === 'did not start in time')) return { key: 'failed', word: 'failed' };
  if (s.status === 'stopped' && s.owner && !s.stoppedBy && /^(idle|ran) for /.test(s.stopReason ?? '')) return { key: 'paused', word: 'paused' };
  if (s.cleanedAt) return { key: 'stopped', word: 'deleted' };
  const word = printable(s.status, 30) || 'unknown';
  return { key: word, word };
}
