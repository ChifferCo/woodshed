// What the agent asks in its pane, read from the screen, and the keys that answer it: the Chat tab answers claude's
// AskUserQuestion and an approval prompt (claude's permission dialog, codex's approval) without the TUI tab. statusd
// types the keys (POST /answer); this file never types blind. It reads the pane (`tmux capture-pane -p`), checks the
// picker on screen is the one being answered (the question's text and its options' labels, or an approval's key: the
// hash of all it asks, as drawn), works out the moves from the row the picker has highlighted, and reads the pane again
// after each step, refusing as soon as the screen is not what the step should have left.
//
// The shapes are claude's and codex's own, captured from their panes (shared/__fixtures__/pane-ask-*.txt and
// pane-permission-*.txt, Claude Code 2.1.247 and 2.1.328). claude's question picker:
//
//   ←  ☐ Colour  ☐ Size  ✔ Submit  →          the tabs: one per question (☒ once answered), Submit with several
//
//   Which colour do you prefer?                 the question (a multi-select one is drawn after `│ `)
//
//   ❯ 1. Red                                    its options, the highlighted one after ❯, a chosen one ending ✔;
//        Warm, high-energy                      under each, its description
//     2. Blue
//     3. Type something.                        then the picker's own rows, which no answer here picks
//   ──────
//     4. Chat about this
//   Enter to select · Tab/Arrow keys to navigate · Esc to cancel
//
// Type something takes an answer of the person's own: with the highlight on it, text typed shows in its place, and Enter
// answers with it. A multi-select question (2.1.335, pane-ask-multi-*.txt) draws each row with a checkbox (`[✔]` once
// Enter turned it on), Type something with one too, and under it a `Next` row with no number (`Submit` when it is the
// only question), which goes on.
//
// With several questions, the last answer opens a review (`Review your answers`, each `● question` over `→ answer`,
// then `1. Submit answers`, `2. Cancel`). An approval is a title (`Do you want to proceed?`, codex's `Would you like to
// run the following command?`) over numbered options from `Yes` to `No`, with what it asks to run above it (claude) or
// between (codex).

import crypto from 'node:crypto';

const RULE = /^\s*─{10,}\s*$/;
const DASHED = /^\s*╌{10,}\s*$/;
const ROW = /^\s*([❯›>])?\s*(\d{1,2})\.\s+(.*?)\s*$/;
const TABS = /[☐☒]/;
const TAB_LINE = /^\s*(?:←\s+)?[☐☒]|^\s*Ask(?:\s+·\s+|\s{2,})\S/;
// From Claude Code 2.1.341 (shared/__fixtures__/pane-ask-341-*.txt) the picker's head is `Ask · Draft store` (one
// question) or `Ask  Colour ✔   Sizes   Submit` (several, ✔ once answered), its own row is the last numbered one, `Type
// something else` until text is typed into it, with no `Chat about this`, and its key hint starts `↑/↓ to navigate`.
const HEADED_TABS = /^\s*Ask(?:\s+·\s+|\s{2,})\S/;
const PICKER_FOOT = /Enter to select\b.*Esc to cancel|↑\/↓ to navigate\b.*\besc to cancel/i;
const REVIEW_HEAD = /^\s*Review your answers\s*$/;
const CLAUDE_TITLE = /^\s*Do you want to .+\?\s*$/;
const CODEX_TITLE = /^\s*Would you like to .+\?\s*$/;
// Its key hint, `Esc to cancel · Tab to amend` up to 2.1.328, `tab to amend · ctrl+x r to report unwanted prompt · esc to
// cancel` from 2.1.341 on (shared/__fixtures__/pane-permission-bash-2.1.341.txt): Esc to cancel first, or last after a `·`.
// Never the question picker's (`Enter to select · … · Esc to cancel`).
const CLAUDE_APPROVAL_FOOT = /^(?![^\n]*(?:\benter to select\b|↑\/↓ to navigate\b))\s*(?:[^\n]*·\s*)?esc to cancel\b/i;
// claude's plan approval (ExitPlanMode, 2.1.341: shared/__fixtures__/pane-plan-approval.txt): the plan between dashed
// rules, a rule, `Would you like to proceed?` over its numbered options, and `esc to cancel` alone under them. Esc leaves
// the plan unapproved and claude waits for the person, who says what to change.
const CLAUDE_PLAN_TITLE = /^\s*Would you like to proceed\?\s*$/;
const CLAUDE_PLAN_FOOT = /^\s*esc to cancel\s*$/i;
// The plan's own lines that go into its key: what tells this plan from another drawn the same way.
const PLAN_KEY_LINES = 12;
const CODEX_APPROVAL_FOOT = /Press enter to confirm/i;
// Grok Build's approval (its source, xai-grok-pager's permissions.rs and prompter.rs at 1.0.45, and the 1.0.92 binary's
// strings; not captured from a pane): `Allow \`git\`?`, `Allow Edit to src/a.ts?`, `Allow Execute?`, over numbered options,
// `Yes, and don't ask again for anything (always-approve mode)`, `Yes, proceed`, `Always allow: …`, `No, and tell Grok
// what to do differently` (or `No, reject (type to add feedback)`). A digit picks its row (`1`–`9`).
const GROK_TITLE = /^\s*Allow .+\?\s*$/;
// OpenCode's (its source, tui/src/routes/session/permission.tsx at v1.19.6; not captured): `△ Permission required` over
// what it asks, then its choices on one line, `Allow once  Allow always  Reject`, the picked one shown by its colour
// alone. Enter takes the picked one (Allow once at first), Esc rejects, and Left walks back to Allow once.
const OPENCODE_TITLE = /^\s*[△▲]?\s*Permission required\s*$/;
const OPENCODE_CHOICES = /^\s*Allow once\s{2,}Allow always\s{2,}Reject\b/;
// Antigravity CLI's (agy 1.5.18, captured: shared/__fixtures__/pane-agy-approval-*.txt): a section name over a rule, what it
// asks (`Requesting permission for:` and the command, or the file's path and its diff), a title ending `?` right over
// the numbered rows (`> 1. Yes, run command` ... `4. No, cancel`), and the key hint `↑/↓ Navigate · …`. The same shape for
// a command (`Run this command?`), a new file (`Allow creation of this file?`) and an edit (`Accept this file edit?`).
// Its own question picker (`Question 1/2: …`, hint `enter Select · esc Skip`) is no approval.
const AGY_FOOT = /^\s*↑\/↓ Navigate\b/;
const AGY_QUESTION = /^\s*Question \d+\/\d+:/;
// What a row that is the picker's own says: no answer from the page picks these.
const OWN_ROW = /^(\[.\]\s*)?(Type something\.?|Type something else|Chat about this|Next)$/;
// The own row while nothing is typed in it.
const TYPE_ROW = /^Type something(?: else|\.)?$/;
// A multi-select question's row that ends it, unnumbered: `Next`, or `Submit` when it is the only question.
const NEXT_ROW = /^(❯)?\s*(Next|Submit)$/;
const CHECKBOX = /^\[(.)\]\s+/;
const CHOSEN = /\s+✔$/;
const SHORTCUT = /\s+\((?:[a-z]|esc|enter)\)$/i;
// The most a field read from the screen keeps.
const MAX_LINE = 300;
const MAX_DETAIL = 6;
// Long questions (a plan summary in AskUserQuestion) run past 1000 characters: matches sessionTranscript.mjs MAX_TEXT.
export const MAX_QUESTION = 8000;
// Scrollback read when a live prompt's bottom is on screen but its top scrolled off: a long wrapped question in a
// narrow pane can run to a few hundred lines.
export const PROMPT_SCROLLBACK = 400;
// An approval's own limit: an MCP tool's prompt draws its arguments, the tool's description and the rule that made it ask, so
// it runs longer than a command's. Past it the page still refuses to answer one it cannot show whole (`complete`).
const MAX_APPROVAL_DETAIL = 30;

/**
 * What an approval asks, exactly: the lines it draws from its head down to its first option, each as on screen (its
 * spaces kept, only the padding at the end dropped), hashed. The page sends it back with its decision, and statusd
 * types only while the pane shows that same text: a command that differs by one space, or in a part the page never
 * showed, is another approval.
 */
export function approvalKey(agent, lines) {
  return crypto.createHash('sha256').update(`${agent}\n${lines.map((l) => l.trimEnd()).join('\n')}`).digest('hex');
}

export const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

function linesOf(pane) {
  return typeof pane === 'string' ? pane.replace(/\r/g, '').split('\n') : [];
}

function lastIndex(lines, re, before = lines.length) {
  for (let i = Math.min(before, lines.length) - 1; i >= 0; i--) if (re.test(lines[i])) return i;
  return -1;
}

function lastNonEmpty(lines, before = lines.length) {
  for (let i = Math.min(before, lines.length) - 1; i >= 0; i--) if (lines[i].trim()) return i;
  return -1;
}

// The last contiguous non-empty block at the bottom of the pane (up to 3 wrapped lines, stopping at a rule or option row).
function bottomBlock(lines, end) {
  let start = end;
  while (start > 0 && end - start < 2 && lines[start - 1].trim() && !RULE.test(lines[start - 1]) && !ROW.test(lines[start - 1])) start--;
  return { start, text: squash(lines.slice(start, end + 1).join(' ')) };
}

// The picker's key hint sits at the bottom of the pane (wrapped onto 2-3 lines in a narrow pane); reading from the
// bottom also keeps an answered picker left in scrollback from matching.
function pickerFoot(lines, end) {
  const block = bottomBlock(lines, end);
  return PICKER_FOOT.test(block.text) ? block.start : -1;
}

// The picker's tab bar sits right under a horizontal rule, never behind a `│` gutter or mid-question.
function findTabLine(lines, before) {
  for (let i = Math.min(before, lines.length) - 1; i >= 1; i--) {
    if (!TAB_LINE.test(lines[i])) continue;
    const above = lastNonEmpty(lines, i);
    if (above !== -1 && RULE.test(lines[above])) return i;
  }
  return -1;
}

// The picker's options are numbered 1..N at the bottom; a numbered list inside the question text above them is not.
function trailingOptions(rows) {
  if (!rows.length || rows.every((r, i) => r.n === i + 1)) return rows;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].n === 1 && rows.slice(i).every((r, k) => r.n === k + 1)) return rows.slice(i);
  }
  return rows;
}

// The numbered rows from `from` to `to`, each with the lines under it (a description, or the rest of a wrapped label).
function rowsOf(lines, from, to) {
  const rows = [];
  for (let i = from; i < to; i++) {
    const m = ROW.exec(lines[i]);
    if (m) {
      rows.push({ n: Number(m[2]), text: m[3], highlighted: Boolean(m[1]), line: i, under: [] });
    } else if (rows.length && lines[i].trim() && !RULE.test(lines[i]) && !DASHED.test(lines[i])) {
      rows[rows.length - 1].under.push(lines[i].trim());
    }
  }
  return rows;
}

/** The tabs of claude's picker: `←  ☒ Colour  ☐ Size  ✔ Submit  →`, or ` ☐ Colour` for one question. */
export function readTabs(line) {
  if (HEADED_TABS.test(String(line))) {
    const rest = String(line).trim().replace(/^Ask\s*/, '');
    if (rest.startsWith('·')) return { questions: [{ name: rest.slice(1).trim(), answered: false }], submit: false };
    const names = rest.split(/\s{2,}/).map((t) => t.trim()).filter(Boolean);
    const submit = names.at(-1) === 'Submit';
    return {
      questions: (submit ? names.slice(0, -1) : names).map((t) => ({ name: t.replace(/\s*✔$/, ''), answered: /✔$/.test(t) })),
      submit,
    };
  }
  const tabs = [];
  for (const m of String(line).matchAll(/([☐☒✔])\s+(.+?)(?=\s{2,}|\s*[☐☒✔→]|\s*$)/g)) {
    tabs.push({ mark: m[1], name: m[2].trim() });
  }
  return {
    questions: tabs.filter((t) => t.mark !== '✔' || t.name !== 'Submit').map((t) => ({ name: t.name, answered: t.mark === '☒' })),
    submit: tabs.some((t) => t.mark === '✔' && t.name === 'Submit'),
  };
}

/**
 * claude's AskUserQuestion picker, as the pane shows it now.
 * @param {string} pane  raw `tmux capture-pane -p` output
 * @returns {null|{step: 'question', question: string, multiSelect: boolean, tabs: object,
 *   options: {n: number, label: string, highlighted: boolean, chosen: boolean}[],
 *   own: null|{n: number, typed: boolean, text: string, highlighted: boolean, chosen: boolean},
 *   next: null|{label: string, highlighted: boolean}, rows: object[], highlighted: number|null}
 *   |{step: 'review', answers: {question: string, answer: string}[], options: object[], highlighted: number|null}}
 *   options are the answers only (not Type something, nor Chat about this). own is the row an answer of the person's
 *   own is typed into: `Type something.` until something is, then that text (typed). next is a multi-select
 *   question's unnumbered `Next` (or `Submit`) row under it. rows are the rows the arrow keys walk, options first, then
 *   own and next; highlighted is the highlighted one's index there
 */
export function readQuestionPicker(pane) {
  const lines = linesOf(pane);
  const end = lastNonEmpty(lines);
  if (end === -1) return null;
  const foot = pickerFoot(lines, end);
  const review = lastIndex(lines, REVIEW_HEAD, end + 1);
  if (foot === -1) return review !== -1 ? readReview(lines, review, end) : null;
  if (review !== -1 && review > foot) return readReview(lines, review, end);
  const tabLine = findTabLine(lines, foot);
  // The picker sits under the rule that ends the conversation above it.
  if (tabLine === -1) return null;
  // Chat about this sits under a rule of its own, and the row right above that rule is the one an answer is typed
  // into: once typed, it shows the text in place of `Type something.`, so only where it is tells it from an option.
  const headed = HEADED_TABS.test(lines[tabLine]);
  const ownRule = headed ? -1 : lastIndex(lines, RULE, foot);
  const ownBlock = ownRule > tabLine && rowsOf(lines, ownRule + 1, foot).some((r) => /^Chat about this$/.test(r.text));
  const rows = trailingOptions(rowsOf(lines, tabLine + 1, ownBlock ? ownRule : foot));
  if (!rows.length) return null;
  if (headed && rows.some((r) => r.text === 'Submit answers')) return readHeadedReview(lines, tabLine, rows);
  const question = squash(lines.slice(tabLine + 1, rows[0].line).map((l) => l.replace(/^\s*│\s?/, '')).join(' '));
  if (!question) return null;
  // A multi-select question's Next (Submit with one question) is drawn under its last row with no number.
  let next = null;
  const last = rows[rows.length - 1];
  const nextAt = last.under.findIndex((l) => NEXT_ROW.test(l));
  if (nextAt !== -1) {
    const m = NEXT_ROW.exec(last.under[nextAt]);
    next = { label: m[2], highlighted: Boolean(m[1]) };
    last.under.splice(nextAt, 1);
  }
  let own = null;
  // A question drawn with checkboxes takes several options; its own row has one too, as does its Next row under it.
  let multiSelect = Boolean(next);
  // From 2.1.341 the own row is the last numbered one, whatever it shows: an answer typed into it replaces `Type
  // something else`, and only its place tells it from an option.
  if (ownBlock || headed) {
    const row = rows.pop();
    const box = CHECKBOX.exec(row.text);
    if (box) multiSelect = true;
    const label = row.text.replace(CHECKBOX, '');
    // The text typed shows in place of `Type something.`, wrapped onto the lines under it as a long label is. A
    // multi-select's checkbox turns on with text in it, which tells an answer that reads `Type something` from the
    // empty row; any other text, `Next` included, is text.
    const typed = !TYPE_ROW.test(label) || Boolean(box && box[1] !== ' ');
    own = {
      n: row.n, typed, text: typed ? squash([label, ...row.under].join(' ')) : '', highlighted: row.highlighted,
      chosen: box ? box[1] !== ' ' : CHOSEN.test(label),
    };
  }
  const answers = [];
  for (const row of rows) {
    let label = row.text;
    const box = CHECKBOX.exec(label);
    if (box) {
      multiSelect = true;
      label = label.replace(CHECKBOX, '');
    }
    if (OWN_ROW.test(label)) break;
    const chosen = CHOSEN.test(label) || (box ? box[1] !== ' ' : false);
    // The lines under it: the rest of a label claude wrapped (at a word, anywhere short of the edge), then its
    // description, indented alike; which is which is known only against the label given (sameLabel).
    answers.push({ n: row.n, label: label.replace(CHOSEN, '').slice(0, MAX_LINE), highlighted: row.highlighted, chosen, under: row.under.slice(0, MAX_DETAIL) });
  }
  const walk = [...answers, ...(own ? [{ ...own, own: true }] : []), ...(next ? [{ ...next, next: true }] : [])];
  const at = walk.findIndex((o) => o.highlighted);
  return {
    step: 'question', question: question.slice(0, MAX_QUESTION + 1), multiSelect, tabs: readTabs(lines[tabLine]), options: answers, own, next,
    rows: walk, highlighted: at === -1 ? null : at,
  };
}

// 2.1.341's review, under its tabs: each question's header and its answer (`Colour:  Red`), then `1. Submit answers`
// and `2. Cancel`. It names each by its header, which the agent's record does not keep: matchReview reads it by answers.
function readHeadedReview(lines, tabLine, rows) {
  const answers = [];
  for (let i = tabLine + 1; i < rows[0].line; i++) {
    const text = lines[i].trim();
    if (!text) continue;
    const m = /^([^:]{1,60}):\s+(.*)$/.exec(text);
    if (m) answers.push({ question: m[1].trim(), answer: m[2] });
    else if (answers.length) answers[answers.length - 1].answer += ` ${text}`;
  }
  const options = rows.map((r) => ({ n: r.n, label: r.text, highlighted: r.highlighted, chosen: false }));
  const at = options.findIndex((o) => o.highlighted);
  return {
    step: 'review', byHeader: true,
    answers: answers.map((a) => ({ question: squash(a.question), answer: squash(a.answer) })),
    options,
    highlighted: at === -1 ? null : at,
  };
}

function readReview(lines, head, end) {
  const rows = trailingOptions(rowsOf(lines, head + 1, end + 1));
  if (!rows.length) return null;
  // A live review sits at the bottom of the pane (with at most a key hint under its options), never in scrollback
  // above a finished turn.
  const trailing = lines.slice(rows[rows.length - 1].line + 1, end + 1).filter((l) => l.trim());
  if (trailing.length && (trailing.length > 2 || !MENU_HINT.test(squash(trailing.join(' '))))) return null;
  const firstRow = rows[0].line;
  const answers = [];
  for (let i = head + 1; i < firstRow; i++) {
    // Claude Code 2.1.337 draws a long question behind a `│` gutter, on each line it wraps onto.
    const text = lines[i].replace(/^\s*│/, '').trim();
    if (text.startsWith('● ')) answers.push({ question: text.slice(2), answer: null });
    else if (text.startsWith('→ ') && answers.length) answers[answers.length - 1].answer = text.slice(2);
    else if (text && answers.length) {
      const last = answers[answers.length - 1];
      if (last.answer === null) last.question += ` ${text}`;
      else last.answer += ` ${text}`;
    }
  }
  const options = rows.map((r) => ({ n: r.n, label: r.text, highlighted: r.highlighted, chosen: false }));
  if (!options.some((o) => o.label === 'Submit answers')) return null;
  const at = options.findIndex((o) => o.highlighted);
  return {
    step: 'review',
    answers: answers.map((a) => ({ question: squash(a.question).slice(0, MAX_QUESTION + 1), answer: squash(a.answer) })),
    options,
    highlighted: at === -1 ? null : at,
  };
}

// claude's `Tip: …` lines over its permission dialog, with the lines a narrow pane wrapped them onto (a 80-column pane
// puts the auto mode tip's last word, `below`, on a line of its own). A line is wrapped onto the next when the next's
// first word would not have fitted after it in the pane's width, which the rule over the dialog spans.
// A block as the agent drew it, for the page to show what it asks faithfully: each line's own indentation and the blank
// lines between kept, only the indentation all of them share taken off, and blank lines at either end dropped.
function asDrawn(raw) {
  const lines = raw.map((l) => l.replace(/\s+$/, ''));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  return lines.map((l) => (l.trim() ? l.slice(indent) : ''));
}

// claude's tip, and the lines it wraps onto, in the one place claude draws one: the line right under the dialog's head
// (`Bash command`). A line starting `Tip:` anywhere else, a command's own line among them, is what it asks, and stays:
// the person approves only what the page showed them.
function dropTips(raw, width) {
  const head = raw.findIndex((l) => l.trim());
  const at = head + 1;
  if (head === -1 || !/^\s*Tip:/.test(raw[at] ?? '')) return raw;
  let end = at;
  while (end + 1 < raw.length && raw[end + 1].trim() && !DASHED.test(raw[end + 1])
    && raw[end].trimEnd().length + 1 + raw[end + 1].trim().split(/\s/)[0].length > width) end++;
  return [...raw.slice(0, at), ...raw.slice(end + 1)];
}

/**
 * An approval the agent waits on: claude's permission dialog, codex's approval, or Grok Build's, OpenCode's or Antigravity's.
 * @param {string} pane
 * @param {string} [agent]  the session's agent: only its own shape is read. Left out, every shape is tried
 * @returns {null|{agent: string, what: string|null, title: string, detail: string[],
 *   options: {n: number, label: string, highlighted: boolean}[], highlighted: number|null, approve: number, deny: number,
 *   keys?: {approve: string[], deny: string[]}, digits?: boolean}}
 *   approve and deny are indexes into options: the first that says Yes (and not `Yes, and …`), and the first that says No.
 *   keys: an approval answered with the same keys whatever is highlighted (OpenCode's, whose highlight is a colour).
 *   digits: one whose rows are picked by their number (Grok Build's)
 */
export function readApproval(pane, agent) {
  const lines = linesOf(pane);
  const end = lastNonEmpty(lines);
  if (end === -1) return null;
  const footStart = bottomBlock(lines, end).start;
  const shapes = [['claude', CLAUDE_TITLE, CLAUDE_APPROVAL_FOOT], ['codex', CODEX_TITLE, CODEX_APPROVAL_FOOT]];
  for (const [who, titleRe, footRe] of shapes) {
    if (agent && agent !== who) continue;
    const foot = lastIndex(lines, footRe, end + 1);
    // A live approval's key hint sits at the bottom of the pane, never in scrollback above another prompt or turn.
    if (foot === -1 || foot < footStart) continue;
    const title = lastIndex(lines, titleRe, foot);
    if (title === -1) continue;
    const rows = rowsOf(lines, title + 1, foot);
    if (!rows.length) continue;
    let what = null;
    let detail;
    let from = title;
    if (who === 'claude') {
      const rule = lastIndex(lines, RULE, title);
      from = rule + 1;
      const head = lines.slice(rule + 1, title).map((l) => l.trim());
      // claude's question picker has its tabs here; it is not an approval, whatever its question says.
      if (rule === -1 || head.some((l) => TABS.test(l))) continue;
      const kept = asDrawn(dropTips(lines.slice(rule + 1, title), lines[rule].trimEnd().length)
        .filter((l) => !/^\s*╌+\s*$/.test(l) && l.trim() !== 'This command requires approval'));
      what = kept.shift()?.trim() ?? null;
      detail = asDrawn(kept);
    } else {
      // codex draws what it asks between the title and its options: the reason, the command.
      detail = asDrawn(lines.slice(title + 1, rows[0].line));
    }
    const read = numberedApproval(who, lines, title, from, rows, what, detail);
    if (read) return read;
  }
  if (!agent || agent === 'claude') {
    const read = claudePlanApproval(lines, end);
    if (read) return read;
  }
  if (!agent || agent === 'grok') {
    const read = grokApproval(lines, end);
    if (read) return read;
  }
  if (!agent || agent === 'antigravity') {
    const read = antigravityApproval(lines, end);
    if (read) return read;
  }
  if (!agent || agent === 'opencode') return opencodeApproval(lines, end);
  return null;
}

// The options and the rest, once an agent's own reader found its title, what it asks and its numbered rows.
function numberedApproval(agent, lines, title, from, rows, what, detail, extra = {}) {
  const options = rows.map((r) => ({ n: r.n, label: r.text.replace(SHORTCUT, '').slice(0, MAX_LINE), highlighted: r.highlighted }));
  // Just this once: never a `Yes, and …` row, which allows it for good or switches the mode. With none, no approval.
  const approve = options.findIndex((o) => /^Yes\b/.test(o.label) && !/^Yes,? and\b/i.test(o.label));
  const deny = options.findIndex((o) => /^No\b/.test(o.label));
  if (approve === -1 || deny === -1) return null;
  const at = options.findIndex((o) => o.highlighted);
  // The page shows the whole of what it asks, or nothing to answer it with: a clipped command could hide its end.
  const complete = detail.length <= MAX_APPROVAL_DETAIL && detail.every((l) => l.length <= MAX_LINE) && (!what || what.length <= MAX_LINE)
    && squash(lines[title]).length <= MAX_LINE;
  return {
    agent,
    key: approvalKey(agent, lines.slice(from, rows[0].line)),
    complete,
    what: what ? what.slice(0, MAX_LINE) : null,
    title: squash(lines[title]).slice(0, MAX_LINE),
    detail: detail.slice(0, MAX_APPROVAL_DETAIL).map((l) => l.slice(0, MAX_LINE)),
    options,
    highlighted: at === -1 ? null : at,
    approve,
    deny,
    ...extra,
  };
}

// claude's plan approval: the page shows the plan itself from claude's record (the ExitPlanMode call's `plan`), so the
// Needs you line asks only whether to go ahead. Approve picks `Yes, manually approve edits`, which leaves each edit to
// ask as before (never the row that switches the mode); Deny is Esc, which keeps claude planning (`escDenies`). With no
// such row it is not one the page answers.
function claudePlanApproval(lines, paneEnd) {
  const foot = lastIndex(lines, CLAUDE_PLAN_FOOT, paneEnd + 1);
  // At most one line (the pane's bottom rule) under it.
  if (foot === -1 || lines.slice(foot + 1, paneEnd + 1).filter((l) => l.trim()).length > 1) return null;
  const title = lastIndex(lines, CLAUDE_PLAN_TITLE, foot);
  if (title === -1) return null;
  // The plan's closing dashed rule, then a rule, right over the title.
  const rule = lastNonEmpty(lines, title);
  const dashed = rule === -1 ? -1 : lastNonEmpty(lines, rule);
  if (rule === -1 || dashed === -1 || !RULE.test(lines[rule]) || !DASHED.test(lines[dashed])) return null;
  const rows = rowsOf(lines, title + 1, foot);
  if (!rows.length || rows.some((r, i) => r.n !== i + 1)) return null;
  const options = rows.map((r) => ({ n: r.n, label: r.text.replace(SHORTCUT, '').slice(0, MAX_LINE), highlighted: r.highlighted }));
  const approve = options.findIndex((o) => /^Yes\b.*\bmanually approve\b/i.test(o.label));
  if (approve === -1) return null;
  const at = options.findIndex((o) => o.highlighted);
  const from = Math.max(0, dashed - PLAN_KEY_LINES);
  return {
    agent: 'claude',
    plan: true,
    key: approvalKey('claude-plan', lines.slice(from, rows[0].line)),
    complete: true,
    what: null,
    title: 'Go ahead with the plan above?',
    detail: [],
    // Deny's own row: Esc, which no row on screen is.
    options: [...options, { n: 0, label: 'Keep planning', highlighted: false }],
    highlighted: at === -1 ? null : at,
    approve,
    deny: options.length,
    escDenies: true,
  };
}

// Grok Build's: a title, what it asks under it, then numbered options down to a blank line or the end of the screen,
// with no key hint of its own known under them. The last such title on screen is the live one.
function grokApproval(lines, paneEnd) {
  const title = lastIndex(lines, GROK_TITLE, paneEnd + 1);
  if (title === -1) return null;
  const first = lines.findIndex((l, i) => i > title && ROW.test(l));
  if (first === -1) return null;
  let end = first + 1;
  while (end <= paneEnd && lines[end].trim() && !RULE.test(lines[end])) end++;
  const rows = rowsOf(lines, first, end);
  // Options numbered from 1, each once: anything else is a list the agent printed, not a prompt.
  if (!rows.length || rows.some((r, i) => r.n !== i + 1)) return null;
  // At most Grok's one-line status bar sits under a live approval.
  if (lines.slice(rows.at(-1).line + 1, paneEnd + 1).filter((l) => l.trim()).length > 1) return null;
  return numberedApproval('grok', lines, title, title, rows, null, asDrawn(lines.slice(title + 1, first)), { digits: true });
}

// Antigravity CLI's: found from its key hint up, to the rows (numbered from 1, each once) and the title over them.
function antigravityApproval(lines, paneEnd) {
  const foot = lastIndex(lines, AGY_FOOT, paneEnd + 1);
  if (foot === -1 || /\benter Select\b/.test(lines[foot])) return null;
  // At most agy's `esc to cancel` footer line sits under its navigation hint.
  if (lines.slice(foot + 1, paneEnd + 1).filter((l) => l.trim()).length > 1) return null;
  let first = -1;
  for (let i = foot - 1; i >= Math.max(0, foot - 30); i--) {
    if (/^\s*[>❯›]?\s*1\.\s/.test(lines[i])) {
      first = i;
      break;
    }
  }
  if (first < 1) return null;
  const title = first - 1;
  if (!/\?\s*$/.test(lines[title]) || AGY_QUESTION.test(lines[title])) return null;
  const rows = rowsOf(lines, first, foot);
  if (!rows.length || rows.some((r, i) => r.n !== i + 1)) return null;
  const rule = lastIndex(lines, RULE, title);
  if (rule < 1) return null;
  const what = lines[rule - 1].trim().slice(0, MAX_LINE) || null;
  return numberedApproval('antigravity', lines, title, rule + 1, rows, what, asDrawn(lines.slice(rule + 1, title)));
}

// OpenCode's: its title, what it asks, and its choices on one line. Its pick shows only as a colour, and Left and Right
// wrap round the three (tui/src/routes/session/permission.tsx in 1.19.6), so no fixed keys reach Allow once from
// wherever the TUI tab left it: answerApproval reads the pick from the colours (opencodeHighlight) and moves from there.
// Esc rejects, whatever is picked.
function opencodeApproval(raw, paneEnd) {
  // Its panel is drawn inside a left border (`┃`), as its input box is.
  const lines = raw.map((l) => l.replace(/^\s*┃ ?/, ''));
  const choices = lastIndex(lines, OPENCODE_CHOICES, paneEnd + 1);
  if (choices === -1) return null;
  // At most the panel's closing border / status line sits under the choices row.
  if (raw.slice(choices + 1, paneEnd + 1).filter((l) => l.trim()).length > 1) return null;
  const title = lastIndex(lines, OPENCODE_TITLE, choices);
  if (title === -1) return null;
  const body = asDrawn(lines.slice(title + 1, choices));
  // Its first line is markdown, a heading's `# ` and all (`# Shell command`): what it asks, without the mark.
  const what = body.shift()?.trim().replace(/^#+\s+/, '') || null;
  const detail = asDrawn(body);
  // The panel's last lines can hold its sidebar's footer, drawn far to its right (`/tmp/r:master` on the real screen),
  // and blank lines: neither is what it asks.
  while (detail.length && (!detail.at(-1).trim() || /^\s{40,}\S/.test(detail.at(-1)))) detail.pop();
  const complete = detail.length <= MAX_DETAIL && detail.every((l) => l.length <= MAX_LINE) && (!what || what.length <= MAX_LINE);
  return {
    agent: 'opencode',
    key: approvalKey('opencode', lines.slice(title, choices)),
    complete,
    what: what ? what.slice(0, MAX_LINE) : null,
    title: 'Permission required',
    detail: detail.slice(0, MAX_DETAIL).map((l) => l.slice(0, MAX_LINE)),
    options: [{ n: 1, label: 'Allow once', highlighted: false }, { n: 2, label: 'Allow always', highlighted: false }, { n: 3, label: 'Reject', highlighted: false }],
    highlighted: null,
    approve: 0,
    deny: 2,
    keys: { deny: ['Escape'] },
  };
}

// Each character of a line from a capture with colours, with the foreground and background it is drawn in.
function cellsOf(line) {
  let fg = '';
  let bg = '';
  const cells = [];
  for (const [, params, text] of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b]+)/g)) {
    if (text !== undefined) {
      for (const ch of text) cells.push({ ch, fg, bg });
      continue;
    }
    const codes = params === '' ? ['0'] : params.split(';');
    for (let i = 0; i < codes.length; i++) {
      const c = Number(codes[i]);
      if (c === 0) { fg = ''; bg = ''; }
      else if (c === 39) fg = '';
      else if (c === 49) bg = '';
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) fg = String(c);
      else if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107)) bg = String(c);
      else if ((c === 38 || c === 48) && codes[i + 1] === '5') { const v = `5;${codes[i + 2]}`; if (c === 38) fg = v; else bg = v; i += 2; }
      else if ((c === 38 || c === 48) && codes[i + 1] === '2') { const v = `2;${codes.slice(i + 2, i + 5).join(';')}`; if (c === 38) fg = v; else bg = v; i += 4; }
    }
  }
  return cells;
}

const OPENCODE_LABELS = ['Allow once', 'Allow always', 'Reject'];
const SGR_RE = /\x1b\[[0-9;]*m/g;

/**
 * Which of OpenCode's three choices is picked, from a capture with its colours (`tmux capture-pane -e -p`): the one
 * whose background differs from the other two's, the theme's warning colour against its menu colour (captured from
 * opencode 1.19.6: shared/__fixtures__/pane-opencode-approval-*.ansi). Null when its choices line is not on screen or
 * the colours do not single one out.
 * @param {string} colored
 * @returns {0|1|2|null}  Allow once, Allow always or Reject
 */
export function opencodeHighlight(colored) {
  if (typeof colored !== 'string') return null;
  const line = colored.split('\n').reverse().find((l) => OPENCODE_LABELS.every((label) => l.replace(SGR_RE, '').includes(label)));
  if (!line) return null;
  const cells = cellsOf(line);
  const plain = cells.map((c) => c.ch).join('');
  const bgs = OPENCODE_LABELS.map((label) => cells[plain.lastIndexOf(label)]?.bg);
  if (bgs.some((b) => b === undefined)) return null;
  // The one on its own: the other two share a background, which is not its.
  const picked = bgs.findIndex((b, i) => {
    const others = bgs.filter((_, j) => j !== i);
    return others[0] === others[1] && others[0] !== b;
  });
  return picked === -1 ? null : picked;
}

/**
 * What the pane asks now, for the Chat tab: a question picker or an approval, or null.
 * @param {string} pane
 */
export function readPrompt(pane, agent) {
  // Only claude asks questions in a picker.
  const picker = !agent || agent === 'claude' ? readQuestionPicker(pane) : null;
  if (picker) return { kind: 'question', ...picker };
  const approval = readApproval(pane, agent);
  return approval ? { kind: 'approval', ...approval } : null;
}

/**
 * Whether the visible pane ends on a prompt's bottom: a live prompt whose top scrolled off the screen needs scrollback
 * to be read whole, while a pane showing no prompt at its bottom never reads scrollback (where an answered prompt may
 * still sit). `kind` narrows to `'question'` or `'approval'` so answering one never expands scrollback for the other.
 * @param {string} pane
 * @param {string} [agent]
 * @param {'question'|'approval'} [kind]
 */
export function hasPromptBottom(pane, agent, kind) {
  const lines = linesOf(pane);
  const end = lastNonEmpty(lines);
  if (end === -1) return false;
  const foot = bottomBlock(lines, end);
  const wantQuestion = !kind || kind === 'question';
  const wantApproval = !kind || kind === 'approval';
  if (wantQuestion && (!agent || agent === 'claude')) {
    if (PICKER_FOOT.test(foot.text)) return true;
    const reviewRows = rowsOf(lines, Math.max(0, end - 10), end + 1);
    if (reviewRows.some((r) => r.text === 'Submit answers')) return true;
  }
  if (wantApproval) {
    if ((!agent || agent === 'claude') && (CLAUDE_APPROVAL_FOOT.test(foot.text) || CLAUDE_PLAN_FOOT.test(foot.text))) return true;
    if ((!agent || agent === 'codex') && CODEX_APPROVAL_FOOT.test(foot.text)) return true;
    if (!agent || agent === 'antigravity') {
      const agyFoot = lastIndex(lines, AGY_FOOT, end + 1);
      if (agyFoot !== -1 && !/\benter Select\b/.test(lines[agyFoot]) && lines.slice(agyFoot + 1, end + 1).filter((l) => l.trim()).length <= 1) return true;
    }
    if (!agent || agent === 'opencode') {
      const choices = lastIndex(lines.map((l) => l.replace(/^\s*┃ ?/, '')), OPENCODE_CHOICES, end + 1);
      if (choices !== -1 && lines.slice(choices + 1, end + 1).filter((l) => l.trim()).length <= 1) return true;
    }
  }
  return false;
}

/**
 * Reads the pane for a live prompt: the visible screen first, and scrollback over it only when the visible screen ends
 * on a prompt (of `kind`, when given) whose top scrolled off.
 * @param {(opts?: {back?: number}) => Promise<string>} capture
 * @param {string} [agent]
 * @param {{kind?: 'question'|'approval'}} [opts]
 */
export async function capturePrompt(capture, agent, { kind } = {}) {
  const visible = await capture();
  const found = readPrompt(visible, agent);
  if ((found && (!kind || found.kind === kind)) || !hasPromptBottom(visible, agent, kind)) return visible;
  return capture({ back: PROMPT_SCROLLBACK });
}

// An option on screen against the label claude was given: its first line, alone or with the lines it wrapped onto under
// it, must be that label, all of it. A shorter option, or another whose first line is the same, is never it. With the
// option's description given too, what follows the label on screen must be that description (or nothing), which tells
// a wrapped label from a description under it: a label that is only the first line of a longer one does not pass.
function sameLabel(option, given, description) {
  const want = squash(given);
  const under = option.under ?? [];
  const rest = (k) => squash(under.slice(k).join(' '));
  // With no description given, nothing tells the label's wrapped lines from a description under it: the label must take
  // every line there is, or the answer goes to the TUI tab.
  const describedHere = (k) => !rest(k) || (description !== undefined && !!squash(description) && rest(k).startsWith(squash(description).slice(0, 40)));
  let text = option.label;
  for (let k = 0; k <= under.length; k++) {
    if (k > 0) text += ` ${under[k - 1]}`;
    if (squash(text) === want && describedHere(k)) return true;
  }
  return false;
}

/**
 * One question's answer, as the page sends it: one option (`pick`), or several of a multi-select question (`picks`),
 * and an answer of the person's own (`text`), typed into the picker's Type something row.
 * @typedef {{question: string, options: string[], descriptions?: string[], multiSelect?: boolean, pick?: number,
 *   picks?: number[], text?: string}} Want
 */

/**
 * @param {ReturnType<typeof readQuestionPicker>} screen
 * @param {Want} want  as the transcript holds it
 * @returns {{ok: true}|{ok: false, why: string}}  why is a code: no-picker, other-question, multi-select, other-options
 */
export function matchQuestion(screen, want) {
  if (!screen) return { ok: false, why: 'no-picker' };
  if (screen.step !== 'question' || squash(screen.question) !== squash(want.question)) return { ok: false, why: 'other-question' };
  if (screen.multiSelect !== Boolean(want.multiSelect)) return { ok: false, why: screen.multiSelect ? 'multi-select' : 'other-options' };
  if (screen.options.length !== want.options.length || !screen.options.every((o, i) => sameLabel(o, want.options[i], want.descriptions?.[i]))) {
    return { ok: false, why: 'other-options' };
  }
  // Text typed in the TUI tab is the person's answer there, unless it is this one's own.
  if (screen.own?.typed && !(want.text && screen.own.text === squash(want.text))) return { ok: false, why: 'other-options' };
  return { ok: true };
}

/**
 * What claude's review shows for an answer: the option, the text typed, or a multi-select's options in their order and
 * the text after them, each after a comma.
 * @param {Want} want
 */
export function answerText(want) {
  if (!want.multiSelect) return want.text ? squash(want.text) : want.options[want.pick];
  const picked = [...(want.picks ?? [])].sort((a, b) => a - b).map((k) => want.options[k]);
  return [...picked, ...(want.text ? [squash(want.text)] : [])].join(', ');
}

/**
 * @param {ReturnType<typeof readQuestionPicker>} screen  the review step
 * @param {Want[]} wants
 */
export function matchReview(screen, wants) {
  if (!screen || screen.step !== 'review') return { ok: false, why: 'no-review' };
  if (screen.answers.length !== wants.length) return { ok: false, why: 'other-answers' };
  // 2.1.341's names each by its header, which the record does not keep: its answers, in order, are what is checked.
  const same = wants.every((w, i) => (screen.byHeader || squash(screen.answers[i].question) === squash(w.question)) && squash(screen.answers[i].answer) === squash(answerText(w)));
  return same ? { ok: true } : { ok: false, why: 'other-answers' };
}

/**
 * @param {ReturnType<typeof readApproval>} screen
 * @param {{key: string}} want  the key of the approval the page showed, from GET /prompt
 */
export function matchApproval(screen, want) {
  if (!screen) return { ok: false, why: 'no-approval' };
  if (screen.key !== want.key) return { ok: false, why: 'other-approval' };
  if (!screen.complete) return { ok: false, why: 'incomplete' };
  return { ok: true };
}

/**
 * The arrow keys that move the picker's highlight to the row at `index`, from the row it has highlighted now.
 * Enter then picks it, once the pane shows the highlight there.
 * @param {{options: object[], rows?: object[], highlighted: number|null}} screen  rows: a question's, which go on past
 *   its options (readQuestionPicker); an approval's are its options
 * @param {number} index
 * @returns {string[]|null}  tmux key names; null when the highlight is on none of the rows, so no count is safe
 */
export function planMoves(screen, index) {
  if (screen?.highlighted === null || screen?.highlighted === undefined || !(screen.rows ?? screen.options)[index]) return null;
  const steps = index - screen.highlighted;
  return Array.from({ length: Math.abs(steps) }, () => (steps > 0 ? 'Down' : 'Up'));
}

// What the page is told when the pane is not what it should be. No text from the pane or the answer.
const REFUSALS = {
  'no-picker': 'the agent\'s terminal shows no question now',
  'other-question': 'the agent\'s terminal shows another question',
  'multi-select': 'the agent\'s terminal asks this question with several options to pick',
  'other-options': 'the options on screen are not the ones shown here',
  'no-review': 'the agent\'s terminal did not show its review of the answers',
  'other-answers': 'the agent\'s terminal shows other answers than the ones sent',
  'no-approval': 'the agent\'s terminal shows no approval now',
  'other-approval': 'the agent\'s terminal asks something else now',
  'incomplete': 'what the agent asks is too long to show here in full',
  'no-highlight': 'the agent\'s terminal shows no highlighted option',
  'not-moved': 'the highlight did not move where it should',
  'still-there': 'the agent\'s terminal still shows the prompt',
  'not-picked': 'the option did not turn on or off as it should',
  'no-typing': 'this session\'s terminal takes no typed answer from here',
  'not-typed': 'the agent\'s terminal did not show the answer typed: finish it in the TUI tab',
};

export class Refusal extends Error {
  /** @param {string} why  a code of REFUSALS @param {number} typed  how many answers were already typed */
  constructor(why, typed = 0) {
    super(`${REFUSALS[why] ?? why}${typed ? ` (${typed} answered in the terminal before it stopped)` : ''}`);
    this.why = why;
    this.typed = typed;
  }
}

/**
 * @typedef {{capture: () => Promise<string>, keys: (...keys: string[]) => Promise<void>, sleep?: (ms: number) => Promise<void>,
 *   waitMs?: number, everyMs?: number, agent?: string, literal?: (text: string) => Promise<void>}} PaneIo
 *   agent: the session's agent, whose approval alone is read. literal: text typed as it is (Grok Build's digits)
 */

// The pane read again until `ok` says yes or the wait is over. Returns the last read and whether it passed.
async function settle(io, read, ok) {
  const sleep = io.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const until = Date.now() + (io.waitMs ?? 3000);
  for (;;) {
    const screen = read(await io.capture());
    if (ok(screen)) return { screen, ok: true };
    if (Date.now() >= until) return { screen, ok: false };
    await sleep(io.everyMs ?? 120);
  }
}

// Moves the highlight to `index` and checks the pane shows it there and is still the same picker.
// Returns the screen it left and how many keys it took.
async function moveTo(io, read, screen, index, still, typed) {
  const moves = planMoves(screen, index);
  if (!moves) throw new Refusal('no-highlight', typed);
  if (!moves.length) return { screen, moves: 0 };
  await io.keys(...moves);
  const moved = await settle(io, read, (s) => s && still(s) && s.highlighted === index);
  if (!moved.ok) throw new Refusal(moved.screen && still(moved.screen) ? 'not-moved' : 'other-question', typed);
  return { screen: moved.screen, moves: moves.length };
}

// Moves the highlight to `index`, as moveTo, then presses Enter.
async function pickRow(io, read, screen, index, still, typed) {
  const { moves } = await moveTo(io, read, screen, index, still, typed);
  await io.keys('Enter');
  return moves;
}

// One question's answer, on the picker showing it: a multi-select's options turned on or off one by one, each checked
// on screen, then the text typed into the own row and checked there too, then Enter (on a multi-select's Next).
// Text goes in only where the terminal types it as it is (io.literal): an Enter in it would answer early.
async function answerOne(io, screen, want, i) {
  const still = (s) => matchQuestion(s, want).ok;
  const read = readQuestionPicker;
  let moves = 0;
  if (!want.multiSelect && !want.text) return pickRow(io, read, screen, want.pick, still, i);
  if (want.text && !io.literal) throw new Refusal('no-typing', i);
  if (want.multiSelect) {
    for (let k = 0; k < want.options.length; k++) {
      const on = want.picks.includes(k);
      if (screen.options[k].chosen === on) continue;
      const moved = await moveTo(io, read, screen, k, still, i);
      moves += moved.moves;
      await io.keys('Enter');
      const turned = await settle(io, read, (s) => s && still(s) && s.options[k].chosen === on);
      if (!turned.ok) throw new Refusal(turned.screen && still(turned.screen) ? 'not-picked' : 'other-question', i);
      screen = turned.screen;
    }
  }
  if (want.text) {
    const ownAt = screen.rows.findIndex((r) => r.own);
    if (ownAt === -1) throw new Refusal('other-options', i);
    // Onto the own row whether or not the text is there already (typed in the TUI tab, or by an answer that stopped):
    // the Enter below goes to the highlighted row, which must be this one.
    const moved = await moveTo(io, read, screen, ownAt, still, i);
    moves += moved.moves;
    screen = moved.screen;
    const shows = (s) => s && still(s) && s.own?.typed && s.own.text === squash(want.text) && s.highlighted === ownAt;
    if (!shows(screen)) {
      try {
        await io.literal(want.text);
      } catch {
        // The terminal's own error quotes the command, the text with it: never passed on, to a log or the page.
        throw new Refusal('not-typed', i);
      }
      const shown = await settle(io, read, shows);
      if (!shown.ok) throw new Refusal('not-typed', i);
      screen = shown.screen;
    }
    // A multi-select's own row with its text, turned off in the TUI tab: Enter turns it on again, checked on screen.
    if (want.multiSelect && !screen.own.chosen) {
      await io.keys('Enter');
      const on = await settle(io, read, (s) => shows(s) && s.own.chosen);
      if (!on.ok) throw new Refusal('not-picked', i);
      screen = on.screen;
    }
  }
  if (!want.multiSelect) {
    await io.keys('Enter');
    return moves;
  }
  const nextAt = screen.rows.findIndex((r) => r.next);
  if (nextAt === -1) throw new Refusal('other-options', i);
  return moves + await pickRow(io, read, screen, nextAt, still, i);
}

/**
 * Answers claude's AskUserQuestion in its pane: each question's option, options or own text, then Submit answers on
 * the review.
 * @param {PaneIo} io
 * @param {Want[]} wants  every question the picker asks, in order
 * @returns {Promise<{moves: number}>}  how many arrow keys it took
 * @throws {Refusal}
 */
export async function answerQuestions(io, wants) {
  let screen = readQuestionPicker(await io.capture());
  // The picker must be on the first question: one the person moved on in the TUI tab is theirs to finish there.
  const first = matchQuestion(screen, wants[0]);
  if (!first.ok) throw new Refusal(first.why);
  if (screen.tabs.questions.length !== wants.length) throw new Refusal('other-question');
  let moves = 0;
  for (let i = 0; i < wants.length; i++) {
    if (i > 0) {
      const next = await settle(io, readQuestionPicker, (s) => matchQuestion(s, wants[i]).ok);
      if (!next.ok) throw new Refusal(matchQuestion(next.screen, wants[i]).why, i);
      screen = next.screen;
    }
    moves += await answerOne(io, screen, wants[i], i);
  }
  if (screen.tabs.submit) {
    const review = await settle(io, readQuestionPicker, (s) => matchReview(s, wants).ok);
    if (!review.ok) throw new Refusal(matchReview(review.screen, wants).why, wants.length);
    const submit = review.screen.options.findIndex((o) => o.label === 'Submit answers');
    moves += await pickRow(io, readQuestionPicker, review.screen, submit, (s) => matchReview(s, wants).ok, wants.length);
  }
  const gone = await settle(io, readQuestionPicker, (s) => !s);
  if (!gone.ok) throw new Refusal('still-there', wants.length);
  return { moves };
}

/**
 * Approves or denies the approval the pane shows, once it is the one the page showed.
 * @param {PaneIo} io
 * @param {{decision: 'approve'|'deny', key: string}} want
 * @returns {Promise<{moves: number, agent: string}>}
 * @throws {Refusal}
 */
export async function answerApproval(io, want) {
  const read = (pane) => readApproval(pane, io.agent);
  const screen = read(await io.capture());
  const same = matchApproval(screen, want);
  if (!same.ok) throw new Refusal(same.why);
  const index = want.decision === 'approve' ? screen.approve : screen.deny;
  let moves = 0;
  if (screen.escDenies && want.decision === 'deny') {
    // claude's plan: Esc, whatever is highlighted.
    await io.keys('Escape');
  } else if (screen.keys && want.decision === 'approve') {
    // OpenCode's: Left as many times as Allow once is from the pick its colours show, then Enter once they show it
    // picked. A pane read without colours (Herdr's) cannot say, so the answer is left to the TUI tab.
    if (!io.colored) throw new Refusal('no-highlight');
    const at = opencodeHighlight(await io.colored());
    if (at === null) throw new Refusal('no-highlight');
    if (at > 0) await io.keys(...Array(at).fill('Left'));
    moves = at;
    const picked = await settle({ ...io, capture: io.colored }, opencodeHighlight, (s) => s === 0);
    if (!picked.ok) throw new Refusal('not-moved');
    const still = read(await io.capture());
    if (!matchApproval(still, want).ok) throw new Refusal(matchApproval(still, want).why);
    await io.keys('Enter');
  } else if (screen.keys) {
    // OpenCode's Esc rejects, whatever is picked.
    await io.keys(...screen.keys.deny);
  } else if (screen.digits && io.literal) {
    // Grok Build's: a row's number picks it, wherever the highlight is. Herdr types no text without an Enter, so there
    // it moves the highlight as for any other.
    await io.literal(String(screen.options[index].n));
  } else {
    moves = await pickRow(io, read, screen, index, (s) => matchApproval(s, want).ok, 0);
  }
  const gone = await settle(io, read, (s) => !matchApproval(s, want).ok);
  if (!gone.ok) throw new Refusal('still-there');
  return { moves, agent: screen.agent };
}

/**
 * Types a message into the agent's pane and sends it, unless a prompt is on screen: the Enter after a message answers
 * a prompt (its highlighted option, often Yes). The pane is read before the text and again after it, just before the
 * Enter, so a prompt that came up while the text went in gets no Enter either. A read that fails stops it the same way.
 * @param {{capture: () => Promise<string>, type: (text: string) => Promise<void>, enter: () => Promise<void>}} io
 * @param {string} text
 * @returns {Promise<{sent: true}|{sent: false, kind: 'question'|'approval'|'menu'|'box'|null, typed: boolean}>}  kind box: the
 *   box held more than the text once it went in (someone typing in the TUI tab)  typed: the text is in
 *   the agent's box, unsent; kind null: the pane could not be read after it went in
 */
// A menu on screen that readPrompt does not know (claude's folder-trust prompt, codex's, a picker of a new version):
// a highlighted numbered row near the bottom with a key hint under it ("Enter to confirm · Esc to exit", "Press enter
// to continue"). An Enter there picks the highlighted row, so no message goes in. The agent's own input box and the
// messages it echoes start with the same marks (`❯ 1. …`), with no such hint under them, and the line that holds the
// text just typed is never one.
const HIGHLIGHTED_ROW = /^\s*[❯›]\s*\d{1,2}\.\s+\S/;
const MENU_HINT = /\b(enter|esc)\b.*\b(confirm|continue|select|cancel|exit|navigate|choose)\b/i;

function menuOn(pane, text) {
  const lines = linesOf(pane).slice(-25);
  const typed = text ? squash(text).slice(0, 20) : '';
  return lines.some((line, i) => HIGHLIGHTED_ROW.test(line) && !(typed && squash(line).includes(typed))
    && lines.slice(i + 1, i + 10).some((l) => MENU_HINT.test(l)));
}

/**
 * What the pane asks of a person now, if anything: a known prompt's kind (`question`, `approval`), or `menu` for any
 * highlighted numbered menu. Nothing is typed while it asks.
 * @returns {string|null}
 */
export function asking(pane, text, agent) {
  const known = readPrompt(pane, agent);
  if (known) return known.kind;
  return menuOn(pane, text) ? 'menu' : null;
}

// The box shows nothing yet, or the start of the text: the agent has not drawn all of it.
function stillDrawing(box, text) {
  if (typeof box !== 'string') return false;
  const bare = (s) => s.replace(/[\s\u00a0]+/g, '');
  return bare(text).startsWith(bare(box));
}

/**
 * Whether the box holds the text just typed and nothing else, as it shows it (wrapped, so whitespace aside). statusd
 * types so that no agent folds it into a `[Pasted …]` placeholder (typingSteps, below), since a placeholder says
 * nothing of whose paste it is: one in the box is never this text, and gets no Enter.
 */
export function holdsOnly(box, text) {
  if (typeof box !== 'string') return false;
  const bare = (s) => s.replace(/[\s\u00a0]+/g, '');
  return bare(box) === bare(text);
}

// How a message is typed so the agent shows it in its box as it is, never folded into a `[Pasted …]` placeholder
// (measured on claude 2.1.328 and codex 0.167): claude folds a fast burst (1200 characters at once, or several lines),
// and shows the same text typed 50 characters at a time, 20 ms apart, with Ctrl-J for each new line (a newline, not
// an Enter). codex swallows an Enter landing in a fast run of plain keys, so it gets bracketed pastes, which it folds
// over about 1000 characters: 400 at a time.
const CLAUDE_CHUNK = 50;
const CODEX_PASTE = 400;

/**
 * @returns {({keys: string}|{paste: string}|{key: string}) & {pauseMs: number}}[]
 */
export function typingSteps(text, agent) {
  const steps = [];
  // Every agent but claude gets pastes: codex as measured; Grok Build and OpenCode, whose typing was not measured, as
  // a bracketed paste is the one way each documents taking text as it is.
  if (agent !== 'claude') {
    const chars = [...text];
    for (let i = 0; i < chars.length; i += CODEX_PASTE) steps.push({ paste: chars.slice(i, i + CODEX_PASTE).join(''), pauseMs: 50 });
    return steps;
  }
  text.split('\n').forEach((line, n) => {
    if (n > 0) steps.push({ key: 'C-j', pauseMs: 20 });
    const chars = [...line];
    for (let i = 0; i < chars.length; i += CLAUDE_CHUNK) steps.push({ keys: chars.slice(i, i + CLAUDE_CHUNK).join(''), pauseMs: 20 });
  });
  return steps;
}

export async function typeMessage(io, text) {
  const before = asking(await io.capture());
  if (before) return { sent: false, kind: before, typed: false };
  await io.type(text);
  // The text is in now: a pane that cannot be read again gets no Enter, and says so, since sending it again would
  // type it twice.
  let pane;
  try {
    pane = await io.capture();
  } catch {
    return { sent: false, kind: null, typed: true };
  }
  const after = asking(pane, text);
  if (after) return { sent: false, kind: after, typed: true };
  // The box holds what was typed, and nothing else: someone typing in the TUI tab between the look before and the
  // text would have their draft sent with it. A paste the agent folds into a placeholder counts as itself.
  // The agent draws what was typed a moment after the keys (claude, measured): read again while the box shows nothing
  // yet or the start of the text, and stop at once when it shows anything else.
  if (io.box) {
    const sleep = io.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const until = Date.now() + (io.settleMs ?? 2000);
    for (;;) {
      let box;
      try {
        box = await io.box(text);
      } catch {
        return { sent: false, kind: null, typed: true };
      }
      if (holdsOnly(box, text)) break;
      if (!stillDrawing(box, text) || Date.now() >= until) return { sent: false, kind: 'box', typed: true };
      await sleep(io.everyMs ?? 100);
    }
  }
  // An Enter that failed leaves the text in, unsent, as above.
  try {
    await io.enter();
  } catch {
    return { sent: false, kind: null, typed: true };
  }
  return { sent: true };
}

// The agent's input box, read from a capture with its colours (`tmux capture-pane -e -p`). claude draws it as `❯ ` between
// two rules, codex as `› ` over its footer. An empty one shows a suggestion or a placeholder in dim (SGR 2), never in
// the plain colours a typed draft has (claude 2.1.328 and codex 0.167, captured): so the box is empty when nothing but
// dim text follows its mark.
const SGR = /\x1b\[([0-9;]*)m/g;
const SGR_ANY = /\x1b\[[0-9;]*m/;

/** The text of a line as drawn, leaving out what it draws dim. */
export function undimmed(line) {
  let dim = false;
  let out = '';
  let at = 0;
  for (const m of line.matchAll(SGR)) {
    if (!dim) out += line.slice(at, m.index);
    const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 38 || c === 48 || c === 58) {
        // Indexed and RGB color parameters can contain numbers also used for attributes.
        if (codes[i + 1] === 5) i += 2;
        else if (codes[i + 1] === 2) i += 4;
      } else if (c === 2) dim = true;
      else if (c === 0 || c === 22) dim = false;
    }
    at = m.index + m[0].length;
  }
  if (!dim) out += line.slice(at);
  return out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

// Whether a line's first visible character, its mark, is drawn bold (SGR 1), as codex draws its box's `›`.
function markInBold(line) {
  let bold = false;
  let at = 0;
  for (const m of line.matchAll(SGR)) {
    if (line.slice(at, m.index).trim()) return bold;
    for (const c of (m[1] === '' ? [0] : m[1].split(';').map(Number))) {
      if (c === 1) bold = true;
      else if (c === 0 || c === 22) bold = false;
    }
    at = m.index + m[0].length;
  }
  return line.slice(at).trim() ? bold : false;
}

// A rule over or under claude's box: a run of `─` from the line's start, with the session's title in it or not
// (`─────── Fix the retry ─`). In a capture with colours it must be drawn in a set foreground, as claude draws its rules
// (38;5;244): a row of dashes typed into a draft has the plain one. A capture with no colours at all (a text fixture)
// is read by its text.
function ruleLine(line, styled) {
  if (!/^\s*─{10,}/.test(PLAIN(line))) return false;
  if (!styled) return true;
  let fg = false;
  let at = 0;
  for (const m of line.matchAll(SGR)) {
    if (line.slice(at, m.index).trim()) return fg;
    const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
    for (let k = 0; k < codes.length; k++) {
      const c = codes[k];
      if (c === 38) { fg = true; k += codes[k + 1] === 5 ? 2 : 4; }
      else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) fg = true;
      else if (c === 39 || c === 0) fg = false;
    }
    at = m.index + m[0].length;
  }
  return line.slice(at).trim() ? fg : false;
}

const PLAIN = (line) => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
// Each agent's own mark: claude's `❯` sits right under a rule; codex's `›`. A line of another's (the session's status
// line starts `›` under claude's box) is not the box.
const BOX_MARKS = { claude: /^\s*❯\s?/, codex: /^\s*›\s?/ };

/**
 * Whether the agent's input box is empty, from a capture with colours.
 * @param {string} colored  `tmux capture-pane -e -p`
 * @param {'claude'|'codex'} agent
 * @returns {boolean|null}  null when no input box is on screen (a menu, a screen of another program)
 */
export function composerEmpty(colored, agent) {
  const text = composerText(colored, agent);
  return text === null ? null : !text;
}

/**
 * The text in the agent's input box, leaving out what it draws dim (its hint), whitespace collapsed.
 * @returns {string|null}  '' for an empty box; null when no input box is on screen
 */
export function composerText(colored, agent) {
  const mark = BOX_MARKS[agent];
  const lines = linesOf(colored);
  const plain = lines.map(PLAIN);
  const styled = SGR_ANY.test(colored);
  // codex's box runs down to its footer, the last line on screen with anything on it.
  let footer = plain.length - 1;
  while (footer > 0 && !plain[footer].trim()) footer--;
  // Where the box starts, by how the agent draws its mark, never by what a line says: claude's `❯` right under a rule,
  // codex's `›` in bold. A draft's own line that starts with either mark is plain text. A capture with scrollback (a
  // long draft runs off the top of the screen) can hold the agent's earlier frames above: the box is the lowest start.
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (!mark.test(plain[i])) continue;
    if (agent === 'claude' ? !(i > 0 && ruleLine(lines[i - 1], styled)) : !markInBold(lines[i])) continue;
    // A menu's highlighted row, with its key hint under it, is not the box. A draft that starts `1. ` is.
    if (HIGHLIGHTED_ROW.test(plain[i]) && plain.slice(i + 1, i + 10).some((l) => MENU_HINT.test(l))) continue;
    starts.push(i);
  }
  if (!starts.length) return null;
  const i = starts[starts.length - 1];
  // The whole draft, blank lines in it too: to the rule under it (claude), or to the footer (codex).
  let text = undimmed(lines[i]).replace(mark, '');
  for (let j = i + 1; j < lines.length; j++) {
    if (agent === 'claude' ? ruleLine(lines[j], styled) : j >= footer) break;
    text += undimmed(lines[j]);
  }
  return text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Whether Grok Build's, OpenCode's or Antigravity's input box holds a draft, from a capture with colours: a message is never
 * typed onto one. None draws its empty box dim, so each is read its own way (captured from grok 1.0.92, opencode 1.19.6 and
 * agy 1.5.18: shared/__fixtures__/pane-{grok,opencode,agy}-box-*.ansi). Grok's box is `│ ❯ ` in a frame, with nothing after its mark
 * when empty, except for a dimmed suggestion. OpenCode's shows its placeholder in the theme's muted colour, and a draft in its text colour, which the
 * model's name on the line under the box has too. agy's is `> ` between two rules, empty or with its mode's hint in bright black
 * (SGR 90), where a draft is in the default colour.
 * @param {string} colored  `tmux capture-pane -e -p`
 * @param {'grok'|'opencode'|'antigravity'} agent
 * @returns {boolean|null}  null when its box is not on screen in a shape this reads
 */
export function draftInBox(colored, agent) {
  if (typeof colored !== 'string') return null;
  const lines = linesOf(colored);
  const plain = lines.map(PLAIN);
  if (agent === 'grok') {
    let at = -1;
    for (let i = 0; i < plain.length; i++) if (/^\s*│\s*❯(\s|$)/.test(plain[i])) at = i;
    if (at === -1) return null;
    let text = undimmed(lines[at]).replace(/^\s*│\s*❯/, '');
    for (let j = at + 1; j < plain.length && !/^\s*╰/.test(plain[j]); j++) text += undimmed(lines[j]).replace(/^\s*│/, '');
    return text.replace(/│\s*$/gm, '').trim() !== '';
  }
  if (agent === 'antigravity') {
    // Its mark `>` right under a rule, the lowest such, and everything down to the next rule: a hint is drawn in bright black.
    const styled = SGR_ANY.test(colored);
    let at = -1;
    // Its rules are found by their text: tmux writes a colour once, so a rule under a hint has none of its own.
    for (let i = 1; i < plain.length; i++) if (/^\s*>(\s|$)/.test(plain[i]) && RULE.test(plain[i - 1])) at = i;
    if (at === -1) return null;
    for (let j = at; j < plain.length && (j === at || !RULE.test(plain[j])); j++) {
      const cells = cellsOf(lines[j]);
      const from = j === at ? cells.findIndex((c) => c.ch === '>') + 1 : 0;
      // Without colours a hint cannot be told from a draft.
      if (cells.slice(from).some((c) => c.ch.trim() && (c.fg !== '90' || !styled))) return true;
    }
    return false;
  }
  if (agent === 'opencode') {
    // Its placeholder and a draft differ only in colour: with none, it cannot say.
    if (!SGR_ANY.test(colored)) return null;
    // The line under the box: `┃  Build · <model> <provider>`, the model in the text colour.
    let meta = -1;
    for (let i = 0; i < plain.length; i++) if (/^\s*┃\s+\S[^·]*·\s+\S/.test(plain[i])) meta = i;
    if (meta === -1) return null;
    const metaCells = cellsOf(lines[meta]);
    const dot = metaCells.findIndex((c) => c.ch === '·');
    const model = metaCells.slice(dot + 1).find((c) => c.ch.trim());
    if (!model) return null;
    // The box's lines above it share the model's background. The sidebar beside them can use the same text color.
    for (let j = meta - 1; j >= 0 && /^\s*┃/.test(plain[j]); j--) {
      const cells = cellsOf(lines[j]);
      const border = cells.findIndex((c) => c.ch === '┃');
      if (cells.slice(border + 1).some((c) => c.ch.trim() && c.fg === model.fg && c.bg === model.bg)) return true;
    }
    return false;
  }
  return null;
}
