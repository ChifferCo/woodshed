// The code review's prompt and verdict, for a review that runs as a Woodshed session (session/review.sh) in place of
// the Actions workflow. The session writes its verdict, summary, merge risk and the full comment into a directory with
// this prompt, then the console submits the formal review and the merge-risk check (console/fleet.mjs, reviewFinished).
//
//   node codeReview.mjs prompt <dir> --pr <n> --head <sha> --server <url> --repo <owner/name> [--reviewer <login>]
//       [--agent Codex]
//       writes <dir>/review-prompt.md, pointing at <dir>/context.md, <dir>/base-rules/, <dir>/instructions.md and
//       <dir>/risk-areas.md, which session/review.sh fills from the base branch
//   node codeReview.mjs answers <records-dir> [reviewer-login] [author-login] [bot]
//       prints what people answered on the pull request (answersMarkdown), for the top of context.md, from the GitHub
//       records session/review.sh wrote there: discussion.jsonl, inline.jsonl and reviews.jsonl
//   node codeReview.mjs verdict <dir> [codex|grok|opencode|antigravity]
//       prints {conclusion, summary, comment, mergeRisk: {tier, reason, summary}, inlineComments, resolved, agents} as
//       JSON, or exits 3 when the session wrote no verdict
//   node codeReview.mjs merge <dir> <codexDir>
//   node codeReview.mjs merge <agent>=<dir> <agent>=<dir>...
//       the same, for a review by several reviewers together (mergeVerdicts): Claude Code (<dir>) and Codex (<codexDir>),
//       or each reviewer named (claude, codex, grok, opencode) with its own directory, the first holding the earlier
//       comments' records; exits 3 when none wrote a verdict
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isMain } from '../isMain.mjs';
import agentRegistry from '../agents.cjs';
import { failureReason } from './failureReason.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONCLUSIONS = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'];
const TIERS = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High' };

/**
 * The review prompt, with the session's paths and the pull request's facts filled in. `agent` names the reviewer in the
 * comment's fold, `<summary>Claude review</summary>` or `<summary>Codex review</summary>`.
 */
export function reviewPrompt({ dir, pr, head, server, repo, reviewer = '', agent = 'Claude' }) {
  return fs.readFileSync(path.join(HERE, 'prompt.txt'), 'utf8')
    .replaceAll('{{DIR}}', dir).replaceAll('{{PR}}', String(pr)).replaceAll('{{HEAD_SHA}}', head)
    .replaceAll('{{SERVER}}', server).replaceAll('{{REPO}}', repo)
    .replaceAll('{{REVIEWER}}', reviewer || 'the review\'s own account').replaceAll('{{AGENT}}', agent);
}

export function writePrompt({ dir, pr, head, server, repo, reviewer = '', agent = 'Claude' }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'review-prompt.md'), reviewPrompt({ dir, pr, head, server, repo, reviewer, agent }));
}

/**
 * The inline comments the session wrote to inline-comments.json: a list of {path, line, body}. A file that is missing
 * or not a list is none; the console checks each one again.
 * @returns {{path: string, line: number, body: string}[]}
 */
export function inlineCommentsIn(dir) {
  let list;
  try {
    list = JSON.parse(readFile(dir, 'inline-comments.json') || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.filter((c) => typeof c?.path === 'string' && Number.isInteger(c?.line) && typeof c?.body === 'string')
    .map((c) => ({ path: c.path.replace(/^\.\//, ''), line: c.line, body: c.body }));
}

/**
 * Whose each earlier inline comment is, from the `**<name>:**` its body opens with when both reviewed (mergeVerdicts
 * marks them so). Read from earlier-comments.jsonl, one GitHub comment record a line ({id, body}, session/review.sh), not
 * from context.md, so no comment's text can pass for a record or end the list. A comment with no such mark, a person's
 * or one from a review by one reviewer, is left out, and with no file every comment is.
 * @param {string[]} names  the reviewers' names, as mergeVerdicts gets them
 * @returns {Map<number, string>}  comment id to reviewer name
 */
export function commentAuthorsIn(dir, names) {
  const authors = new Map();
  for (const line of readFile(dir, 'earlier-comments.jsonl').split('\n')) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Number.isSafeInteger(record?.id) || typeof record.body !== 'string') continue;
    const name = /^\*\*([^*\n]+):\*\*/.exec(record.body)?.[1];
    if (names.includes(name)) authors.set(record.id, name);
  }
  return authors;
}

/**
 * What people answered on the pull request, for the top of context.md, so every reviewer reads the same answers in the
 * same form whatever it reads first: each comment, reply on a review thread and review body by a person (not a bot and
 * not the review's own account), oldest first, a reply with the finding it answers quoted. Before this, a reply on a
 * thread was one line among the inline comments that named no comment it answered, an author's review body was not read
 * at all, and both came after every earlier review's full text, which a reviewer reading the file's head never reached.
 * @param {{discussion?: object[], inline?: object[], reviews?: object[], reviewer?: string, author?: string, authorIsBot?: boolean}} records
 *   GitHub's REST records: the issue's comments, the pull request's review comments and its reviews; the pull request's
 *   author, and whether an app opened it
 * @returns {string}  markdown, starting with its heading
 */
export function answersMarkdown({ discussion = [], inline = [], reviews = [], reviewer = '', author = '', authorIsBot = false } = {}) {
  const own = reviewer.replace(/\[bot\]$/, '').toLowerCase();
  // Anyone can comment on a public repository: the author's answers are marked, so a passer-by's never reads as theirs.
  // On a pull request an app opened (a shared session's), no person is its author: the people who own the repository or
  // write to it answer for it, by GitHub's own record of each comment's writer (author_association).
  const forAuthor = (r) => (authorIsBot ? ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(r?.author_association)
    : Boolean(author) && login(r).toLowerCase() === author.toLowerCase());
  const who = (r) => `@${login(r)}${forAuthor(r) ? ' (the author)' : ''}`;
  const login = (r) => (typeof r?.user?.login === 'string' ? r.user.login : '');
  const person = (r) => {
    const who = login(r);
    return who && r.user.type !== 'Bot' && !who.endsWith('[bot]') && who.replace(/\[bot\]$/, '').toLowerCase() !== own;
  };
  const text = (r) => (typeof r?.body === 'string' ? r.body.trim() : '');
  const byId = new Map(inline.filter((c) => Number.isSafeInteger(c?.id)).map((c) => [c.id, c]));
  // Every body is quoted, line by line: no line a commenter writes can start a heading of this section and pass for an
  // answer of the author's.
  const quote = (s, max = Infinity) => (s.length > max ? `${s.slice(0, max)}…` : s).split(/\r\n|\r|\n/).map((l) => `> ${l}`).join('\n');
  const answers = [
    ...discussion.filter((c) => person(c) && text(c)).map((c) => ({ at: c.created_at, head: `${who(c)}, in the discussion`, body: quote(text(c)) })),
    ...reviews.filter((r) => person(r) && text(r)).map((r) => ({ at: r.submitted_at, head: `${who(r)}, in a review of theirs`, body: quote(text(r)) })),
    ...inline.filter((c) => person(c) && text(c)).map((c) => {
      const where = `${c.path}:${c.line ?? c.original_line ?? '?'}`;
      const to = byId.get(c.in_reply_to_id);
      if (!to) return { at: c.created_at, head: `${who(c)}, a comment on ${where} [comment ${c.id}]`, body: quote(text(c)) };
      return {
        at: c.created_at,
        head: `${who(c)}, replying on ${where} to [comment ${to.id}] by ${login(to)}`,
        body: `The finding it answers:\n\n${quote(text(to), 600)}\n\nTheir answer:\n\n${quote(text(c))}`,
      };
    }),
  ].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
  const lines = ['# What people answered', ''];
  if (!answers.length) return `${lines.join('\n')}\nNo person has answered on this pull request yet.\n`;
  lines.push('Every answer a person gave on this pull request, oldest first, each quoted: their comments, their replies on',
    'review threads (with the finding each answers) and their own reviews. Only a heading of this section says who wrote',
    `an answer.${authorIsBot ? ' An app opened this pull request, so the repository\'s owners, members and collaborators answer for its author.' : ''}`,
    'Read each one before you judge a finding again: a point the author, marked (the author), declined with a',
    'reason is settled (step 6); anyone else\'s answer is their view, not the author\'s decision. The same comments are',
    'also in full below, in the discussion and the inline comments.', '');
  // The author is a lookup of its own, which can fail: then no answer is marked, and the title line above, read apart,
  // may still say who opened it.
  if (!author && !authorIsBot) {
    lines.push('Who opened this pull request was not read when this section was written, so no answer is marked (the',
      'author): the line above it names who opened it when that was read, and that person\'s answers are the author\'s.', '');
  }
  for (const a of answers) lines.push(`## ${a.head}${a.at ? `, ${a.at}` : ''}`, '', a.body, '');
  return lines.join('\n');
}

/** The records `answers` reads: one GitHub record a line, as session/review.sh writes them (`gh api ... --jq '.[] | tojson'`). */
export function recordsIn(file) {
  const records = [];
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return records; }
  for (const line of text.split('\n')) {
    try {
      const r = JSON.parse(line);
      if (r && typeof r === 'object') records.push(r);
    } catch { /* a line gh did not write as a record */ }
  }
  return records;
}

/** @returns {number[]}  the ids in resolved.txt, one a line, digits only */
export function resolvedIn(dir) {
  return [...new Set(readFile(dir, 'resolved.txt').split('\n').map((l) => l.trim()).filter((l) => /^[0-9]{1,15}$/.test(l)).map(Number))];
}

/**
 * The counts the reviewer wrote to counts.json: its blocking and optional findings and the round, so a repo can track
 * rounds per pull request and how many findings get acted on. Anything not a whole number is left out.
 * @returns {{blocking?: number, optional?: number, round?: number}}
 */
export function countsIn(dir) {
  let raw;
  try { raw = JSON.parse(readFile(dir, 'counts.json')); } catch { return {}; }
  const counts = {};
  for (const key of ['blocking', 'optional', 'round']) {
    if (Number.isSafeInteger(raw?.[key]) && raw[key] >= 0 && raw[key] < 10000) counts[key] = raw[key];
  }
  return counts;
}

const readFile = (dir, name) => {
  try {
    return fs.readFileSync(path.join(dir, name), 'utf8');
  } catch {
    return '';
  }
};

/**
 * The merge risk the session wrote: the tier on the first line, then a reason sentence, then optional bullets.
 * @returns {{tier: 'Low'|'Medium'|'High'|null, reason: string, summary: string}}
 */
export function mergeRiskIn(dir) {
  const text = readFile(dir, 'merge-risk.md').trim();
  if (!text) return { tier: null, reason: '', summary: '' };
  const [first, ...rest] = text.split('\n');
  const tier = TIERS[first.trim().toUpperCase()] ?? null;
  const reason = (rest.find((l) => l.trim() && !l.trim().startsWith('-')) ?? '').trim();
  return { tier, reason, summary: text };
}

/**
 * What the review session decided, read back for the console to submit. `conclusion` is null when the session wrote no
 * verdict (it could not review), so the console posts nothing and the pull request stays unapproved.
 * @returns {{conclusion: 'APPROVE'|'REQUEST_CHANGES'|'COMMENT'|null, summary: string, comment: string,
 *   mergeRisk: {tier: string|null, reason: string, summary: string}, inlineComments: object[], resolved: number[],
 *   counts: {blocking?: number, optional?: number, round?: number}}}
 */
export function verdictIn(dir) {
  const raw = readFile(dir, 'verdict.txt').trim().toUpperCase().replace(/[^A-Z_]/g, '');
  const conclusion = CONCLUSIONS.includes(raw) ? raw : null;
  const mergeRisk = mergeRiskIn(dir);
  return {
    conclusion, summary: readFile(dir, 'summary.md').trim(), comment: readFile(dir, 'review-comment.md').trim(), mergeRisk,
    inlineComments: inlineCommentsIn(dir), resolved: resolvedIn(dir), counts: countsIn(dir),
  };
}

/** Why the reviewer in `dir` wrote no verdict, as session/review.sh left it (empty when it did not). */
function reasonIn(dir) {
  try { return fs.readFileSync(path.join(dir, 'why-no-verdict.txt'), 'utf8').trim(); } catch { return ''; }
}

const STRICTNESS = { APPROVE: 0, COMMENT: 1, REQUEST_CHANGES: 2 };
const TIER_ORDER = { Low: 0, Medium: 1, High: 2 };
// As many inline comments as the console posts in one review (console/reviewSessions.mjs).
const MAX_INLINE_COMMENTS = 30;

function hasHighRiskEvidence({ reason, summary }) {
  return Boolean(reason) && /^- Verify before merging:[ \t]+\S/m.test(summary);
}

function combinedMergeRisk(reviews) {
  const rated = reviews.filter(({ verdict }) => verdict.mergeRisk.tier);
  const highest = rated.reduce((a, b) => (!a || TIER_ORDER[b.verdict.mergeRisk.tier] > TIER_ORDER[a.verdict.mergeRisk.tier] ? b : a), null);
  if (!highest) return { tier: null, reason: '', summary: '' };

  const tier = highest.verdict.mergeRisk.tier;
  const highestReports = rated.filter(({ verdict }) => verdict.mergeRisk.tier === tier);
  const supportedHigh = tier === 'High' && highestReports.find(({ verdict }) => hasHighRiskEvidence(verdict.mergeRisk));
  const { name, verdict: { mergeRisk } } = supportedHigh || highest;
  if (rated.length < 2 || highestReports.length === rated.length) return { ...mergeRisk };
  return { ...mergeRisk, summary: `${mergeRisk.summary}\n\n(The higher of the reviewers' tiers: ${name}'s.)` };
}

/**
 * One review from several reviewers' verdicts, each `{name, verdict}` with a verdict as verdictIn reads it. The strictest
 * conclusion wins (REQUEST_CHANGES, then COMMENT, then APPROVE), so a pull request is approved only when both approve.
 * The highest reported risk tier wins. The comment and summary keep a section from each, and the inline comments
 * say whose they are.
 * An earlier comment one of them wrote (`authors`) is resolved when that one found it fixed: the other often leaves a
 * finding that is not its own off its list. One with no known writer, or whose writer wrote no verdict, is resolved only
 * when every reviewer with a verdict found it fixed. A reviewer that wrote no verdict is left out, and the comment says
 * so; with neither, the conclusion is null.
 * @param {{name: string, verdict: ReturnType<typeof verdictIn>}[]} reviews
 * @param {{authors?: Map<number, string>, reasons?: Record<string, string>}} [options]  each earlier comment's writer, from
 *   commentAuthorsIn, and why a reviewer wrote no verdict, by name (failureReason)
 */
export function mergeVerdicts(reviews, { authors = new Map(), reasons = {} } = {}) {
  const done = reviews.filter((r) => r.verdict.conclusion);
  const missing = reviews.filter((r) => !r.verdict.conclusion).map((r) => r.name);
  if (!done.length) return { ...reviews[0].verdict, conclusion: null, why: missing.map((n) => `${n}: ${reasons[n] || 'no reason found'}`).join('; ') };
  const whyNot = (name) => (reasons[name] ? ` (${reasons[name]})` : '');
  const missingNote = missing.length ? `${missing.map((n) => `${n}${whyNot(n)}`).join(' and ')} wrote no verdict, so this is ${done.map((r) => r.name).join(' and ')}'s alone.` : '';
  const conclusion = done.map((r) => r.verdict.conclusion).reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a));
  const mergeRisk = combinedMergeRisk(done);
  // The note goes after every reviewer's section too, so a partial run of three or more reads as one.
  const sections = (field) => [
    ...(done.length === 1 ? [done[0].verdict[field]] : done.filter((r) => r.verdict[field]).map((r) => `### ${r.name}: ${r.verdict.conclusion}\n\n${r.verdict[field]}`)),
    missingNote,
  ].filter(Boolean).join('\n\n');
  const perReviewer = Math.max(1, Math.floor(MAX_INLINE_COMMENTS / done.length));
  const inlineComments = done.flatMap((r) => r.verdict.inlineComments.slice(0, perReviewer)
    .map((c) => ({ ...c, body: done.length > 1 ? `**${r.name}:** ${c.body}` : c.body })));
  const fixedBy = (id) => {
    const writer = done.find((r) => r.name === authors.get(id));
    return writer ? writer.verdict.resolved.includes(id) : done.every((r) => r.verdict.resolved.includes(id));
  };
  const resolved = [...new Set(done.flatMap((r) => r.verdict.resolved))].filter(fixedBy);
  // Findings add up across reviewers; the round is the latest any of them counted.
  const counts = {};
  for (const key of ['blocking', 'optional']) {
    const given = done.map((r) => r.verdict.counts?.[key]).filter((n) => n !== undefined);
    if (given.length) counts[key] = given.reduce((a, b) => a + b, 0);
  }
  const rounds = done.map((r) => r.verdict.counts?.round).filter((n) => n !== undefined);
  if (rounds.length) counts.round = Math.max(...rounds);
  return { conclusion, summary: sections('summary'), comment: sections('comment'), mergeRisk, inlineComments, resolved, counts };
}

function main([command, dir, other, ...more]) {
  const { values } = command === 'prompt' ? parseArgs({
    args: process.argv.slice(4),
    options: { pr: { type: 'string' }, head: { type: 'string' }, server: { type: 'string' }, repo: { type: 'string' }, reviewer: { type: 'string' }, agent: { type: 'string' } },
  }) : { values: {} };
  if (command === 'prompt' && dir && values.pr && values.head && values.server && values.repo) {
    writePrompt({ dir, pr: values.pr, head: values.head, server: values.server, repo: values.repo, reviewer: values.reviewer ?? '', agent: values.agent ?? 'Claude' });
    return;
  }
  if (command === 'answers' && dir) {
    // answers <records-dir> [reviewer] [author] [bot]: prints what people answered, from discussion.jsonl, inline.jsonl and
    // reviews.jsonl, the pull request's author's answers marked (`bot` when an app opened it: its collaborators' are).
    const read = (name) => recordsIn(path.join(dir, name));
    process.stdout.write(answersMarkdown({ discussion: read('discussion.jsonl'), inline: read('inline.jsonl'), reviews: read('reviews.jsonl'), reviewer: other ?? '', author: more[0] ?? '', authorIsBot: more[1] === 'bot' }));
    return;
  }
  if (command === 'verdict' && dir) {
    const verdict = verdictIn(dir);
    if (!verdict.conclusion) process.exit(3);
    process.stdout.write(`${JSON.stringify({ ...verdict, agents: [agentRegistry.REVIEW_AGENT_IDS.includes(other) ? other : 'claude'] })}\n`);
    return;
  }
  if (command === 'reason' && dir) {
    // reason <agent-dir> <log> [exit]: writes <agent-dir>/why-no-verdict.txt when the reviewer wrote no verdict.
    const [log, exit] = [other, more[0]];
    if (verdictIn(dir).conclusion) return;
    // A reason the run already wrote (a reviewer that was skipped, not one that failed) is kept.
    if (fs.existsSync(path.join(dir, 'why-no-verdict.txt'))) return;
    let text = '';
    try { text = fs.readFileSync(log, 'utf8'); } catch { /* no log: said so in the reason */ }
    const why = failureReason({ log: text, exit: exit === undefined || exit === '' ? null : Number(exit) });
    fs.writeFileSync(path.join(dir, 'why-no-verdict.txt'), `${why}\n`);
    return;
  }
  if (command === 'merge' && dir && other) {
    // Each reviewer named with its directory, or the two from before others reviewed: Claude Code's and Codex's.
    const named = [dir, other, ...more].every((arg) => /^[a-z]+=./.test(arg));
    const pairs = named ? [dir, other, ...more].map((arg) => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]) : [['claude', dir], ['codex', other]];
    if (pairs.some(([agent]) => !agentRegistry.REVIEW_AGENT_IDS.includes(agent)) || new Set(pairs.map(([agent]) => agent)).size !== pairs.length) {
      throw new Error(`merge names each reviewer once, of ${agentRegistry.REVIEW_AGENT_IDS.join(', ')}`);
    }
    const reviews = pairs.map(([agent, path]) => ({ agent, name: agentRegistry.agent(agent).product, verdict: verdictIn(path) }));
    const reasons = Object.fromEntries(reviews.map((r, i) => [r.name, reasonIn(pairs[i][1])]).filter(([, why]) => why));
    const verdict = mergeVerdicts(reviews, { authors: commentAuthorsIn(pairs[0][1], reviews.map((r) => r.name)), reasons });
    if (!verdict.conclusion) {
      process.stderr.write(`${verdict.why}\n`);
      process.exit(3);
    }
    const agents = reviews.filter((r) => r.verdict.conclusion).map((r) => r.agent);
    process.stdout.write(`${JSON.stringify({ ...verdict, agents })}\n`);
    return;
  }
  throw new Error('usage: codeReview.mjs prompt <dir> --pr --head --server --repo [--reviewer] [--agent] | answers <records-dir> [reviewer] [author] [bot] | verdict <dir> [codex|grok|opencode] | merge <dir> <codexDir> | merge <agent>=<dir>...');
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2));
}
