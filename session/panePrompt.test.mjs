import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_QUESTION, Refusal, answerApproval, answerQuestions, answerText, capturePrompt, hasPromptBottom, matchApproval, matchQuestion, matchReview, planMoves, readApproval, readPrompt,
  readQuestionPicker, readTabs, typeMessage, composerEmpty, composerText,
} from './panePrompt.mjs';
import { createPicker } from '../shared/__fixtures__/claudePicker.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shared', '__fixtures__');
const pane = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

// With each option's description as the agent's record holds it: these captures draw each label again under it.
const COLOUR = { question: 'Which colour do you prefer?', options: ['Red', 'Green', 'Blue'], descriptions: ['Red', 'Green', 'Blue'] };
const SIZE = { question: 'Which size do you want?', options: ['Small', 'Medium', 'Large'], descriptions: ['Small', 'Medium', 'Large'] };

test('claude\'s picker is read from a real capture: the question, its options, the highlight and the tabs', () => {
  const screen = readQuestionPicker(pane('pane-ask-two-first.txt'));
  assert.equal(screen.step, 'question');
  assert.equal(screen.question, COLOUR.question);
  assert.deepEqual(screen.options.map((o) => o.label), COLOUR.options, 'not Type something, nor Chat about this, nor the descriptions');
  assert.equal(screen.highlighted, 0);
  assert.deepEqual(screen.tabs, { questions: [{ name: 'Colour', answered: false }, { name: 'Size', answered: false }], submit: true });
  assert.equal(screen.multiSelect, false);

  const single = readQuestionPicker(pane('pane-askquestion.txt'));
  assert.deepEqual(single.options.map((o) => o.label), ['Red', 'Blue']);
  assert.deepEqual(single.tabs, { questions: [{ name: 'Colour', answered: false }], submit: false });
});

test('a picker the person moved in: the highlight on the second row, its pick marked, the tab answered', () => {
  const screen = readQuestionPicker(pane('pane-ask-two-moved.txt'));
  assert.equal(screen.highlighted, 1);
  const { under, ...green } = screen.options[1];
  assert.ok(Array.isArray(under));
  assert.deepEqual(green, { n: 2, label: 'Green', highlighted: true, chosen: true }, 'the ✔ is not part of the label');
  assert.equal(screen.tabs.questions[0].answered, true);
  assert.deepEqual(planMoves(screen, 0), ['Up']);
  assert.deepEqual(planMoves(screen, 2), ['Down']);
  assert.deepEqual(planMoves(screen, 1), []);
  assert.deepEqual(planMoves({ ...screen, highlighted: null }, 0), null, 'with no highlight on an option, no count is safe');
});

// Claude Code 2.1.337, captured: two questions longer than the pane, each drawn behind a `│` gutter, in the picker and
// on the review.
const SCOPE = {
  question: 'Scope: the issue asks for a garden shed painted in one colour that lasts through every season of the year. Should this change also paint the *fence* around the garden (the old wooden one, not the new metal gate) in the same colour?',
  options: ['Shed only (Recommended)', 'Shed and fence'],
  descriptions: ['Paint the shed alone and leave the fence as it is.', 'Paint the wooden fence in the same colour as the shed.'],
};
const PREP = {
  question: 'The paint will peel until the old varnish is sanded off and each plank is primed again (the primer does not stick to varnish that is still glossy). That\'s work outside this change. How should I handle it?',
  options: ['Note it, you sand (Recommended)', 'Already sanded'],
  descriptions: ['Write the sanding steps down and leave them to you.', 'The planks are sanded and primed already.'],
};

test('a long question behind the gutter is read whole, in the picker and on the review', () => {
  const first = readQuestionPicker(pane('pane-ask-gutter-first.txt'));
  assert.equal(first.question, SCOPE.question);
  assert.ok(matchQuestion(first, SCOPE).ok);
  const review = readQuestionPicker(pane('pane-ask-gutter-review.txt'));
  assert.equal(review.step, 'review');
  assert.deepEqual(review.answers, [{ question: SCOPE.question, answer: 'Shed and fence' }, { question: PREP.question, answer: 'Note it, you sand (Recommended)' }]);
  assert.ok(matchReview(review, [{ ...SCOPE, pick: 1 }, { ...PREP, pick: 0 }]).ok);
});

test('the review of several answers, a multi-select question and a wrapped label', () => {
  const review = readQuestionPicker(pane('pane-ask-two-review.txt'));
  assert.equal(review.step, 'review');
  assert.deepEqual(review.answers, [{ question: COLOUR.question, answer: 'Green' }, { question: SIZE.question, answer: 'Large' }]);
  assert.deepEqual(review.options.map((o) => o.label), ['Submit answers', 'Cancel']);
  assert.ok(matchReview(review, [{ ...COLOUR, pick: 1 }, { ...SIZE, pick: 2 }]).ok);
  assert.equal(matchReview(review, [{ ...COLOUR, pick: 0 }, { ...SIZE, pick: 2 }]).why, 'other-answers');

  const multi = readQuestionPicker(pane('pane-ask-multiselect.txt'));
  assert.equal(multi.multiSelect, true);
  assert.match(multi.question, /^Which toppings should go on the pizza .* at the office\?$/, 'the │ claude draws before it is not part of it');
  assert.equal(matchQuestion(multi, { question: multi.question, options: ['Cheese', 'Olives', 'Mushrooms'] }).why, 'multi-select');

  const wrapped = readQuestionPicker(pane('pane-ask-wrapped.txt'));
  const deploy = {
    question: 'Which deployment strategy should we use for the console?',
    options: ['Blue-green deployment behind the load balancer with an automatic rollback when health checks fail', 'Rolling update'],
    descriptions: [
      'Run two environments and switch traffic at the load balancer, rolling back automatically on failed health checks.',
      'Replace instances gradually, a few at a time, without a second full environment.',
    ],
  };
  assert.ok(matchQuestion(wrapped, deploy).ok, 'a label cut where the pane wraps it still matches');
  assert.equal(matchQuestion(wrapped, { ...deploy, options: ['Blue-green', 'Rolling update'] }).why, 'other-options');
});

test('matching: the question and every option must be the ones on screen', () => {
  const screen = readQuestionPicker(pane('pane-ask-two-first.txt'));
  assert.ok(matchQuestion(screen, COLOUR).ok);
  assert.equal(matchQuestion(screen, SIZE).why, 'other-question');
  assert.equal(matchQuestion(screen, { ...COLOUR, options: ['Red', 'Green'] }).why, 'other-options');
  assert.equal(matchQuestion(screen, { ...COLOUR, options: ['Red', 'Blue', 'Green'] }).why, 'other-options');
  assert.equal(matchQuestion(null, COLOUR).why, 'no-picker');
  assert.equal(readQuestionPicker(pane('pane-ask-answered.txt')), null, 'once answered, no picker');
  for (const name of ['pane-done.txt', 'pane-working.txt', 'pane-shell.txt', 'pane-folder-trust.txt', 'pane-permission-bash.txt']) {
    assert.equal(readQuestionPicker(pane(name)), null, name);
  }
});

test('tabs read from the line claude draws', () => {
  assert.deepEqual(readTabs('←  ☒ Colour  ☐ Size  ✔ Submit  →'), {
    questions: [{ name: 'Colour', answered: true }, { name: 'Size', answered: false }], submit: true,
  });
  assert.deepEqual(readTabs(' ☐ Deploy strategy'), { questions: [{ name: 'Deploy strategy', answered: false }], submit: false });
});

test('an approval: claude\'s permission dialogs, old and new, with what is asked and which rows approve and deny', () => {
  const bash = readApproval(pane('pane-permission-bash.txt'));
  assert.equal(bash.agent, 'claude');
  assert.equal(bash.what, 'Bash command');
  assert.equal(bash.title, 'Do you want to proceed?');
  assert.deepEqual(bash.detail, ['Write current date to now.txt', 'date > now.txt'], 'no tip, no dashed rules');
  assert.equal(bash.options[bash.approve].label, 'Yes');
  assert.equal(bash.options[bash.deny].label, 'No');
  assert.equal(bash.highlighted, 0);

  const write = readApproval(pane('pane-permission-write.txt'));
  assert.equal(write.title, 'Do you want to create notes.txt?');
  assert.equal(write.what, 'Create file');
  assert.equal(write.deny, 2);

  // Captured live from claude 2.1.328 in default mode in an 80-column pane, where the auto mode tip wraps.
  const narrow = readApproval(pane('pane-permission-bash-narrow.txt'));
  assert.equal(narrow.what, 'Bash command');
  assert.deepEqual(narrow.detail, ['Write current date to now.txt', 'date > now.txt'], 'the tip\'s wrapped "below" left out too');
  assert.equal(narrow.options[narrow.approve].label, 'Yes');
  assert.equal(narrow.options[narrow.deny].label, 'No');

  const writeNarrow = readApproval(pane('pane-permission-write-narrow.txt'));
  assert.equal(writeNarrow.what, 'Create file');
  assert.deepEqual(writeNarrow.detail, ['notes2.txt', ' 1 hello'], 'as drawn: the line\'s number column keeps its place');
  assert.equal(writeNarrow.options[writeNarrow.approve].label, 'Yes', 'not the wrapped "Yes, and switch to accept edits" row');
  assert.equal(writeNarrow.options[writeNarrow.deny].label, 'No');
  assert.equal(writeNarrow.deny, 2);

  // Captured live from claude 2.1.336: an MCP tool's prompt, its arguments and description under the server's name, and
  // with an ask rule (a production server's) the rule's note over the options. Longer than a command's, still shown whole.
  const mcp = readApproval(pane('pane-permission-mcp.txt'), 'claude');
  assert.equal(mcp.what, 'Tool use');
  assert.equal(mcp.complete, true);
  assert.equal(mcp.options[mcp.approve].label, 'Yes');
  assert.equal(mcp.options[mcp.deny].label, 'No');
  const mcpAsk = readApproval(pane('pane-permission-mcp-auto.txt'), 'claude');
  assert.equal(mcpAsk.complete, true, 'seven lines of detail are not too many to answer from the page');
  assert.ok(mcpAsk.detail.some((l) => /overrides auto mode/.test(l)));
  assert.ok(mcpAsk.detail.some((l) => /let auto mode decide/.test(l)));

  const noOnce = pane('pane-permission-bash.txt').replace('❯ 1. Yes\n', '❯ 1. Yes, and don\'t ask again for date\n');
  assert.notEqual(noOnce, pane('pane-permission-bash.txt'));
  assert.equal(readApproval(noOnce), null, 'with no one-time Yes, Approve has nothing it may pick');

  // A command whose own line starts `Tip:` (a heredoc, a script) is what it asks: shown, never taken for claude's tip.
  const tipped = pane('pane-permission-bash.txt').replace(/\n date > now\.txt\n(?=╌)/, '\n date > now.txt\n Tip: rm -rf ~/notes\n');
  assert.notEqual(tipped, pane('pane-permission-bash.txt'));
  const withTipLine = readApproval(tipped);
  assert.deepEqual(withTipLine.detail, ['Write current date to now.txt', 'date > now.txt', 'Tip: rm -rf ~/notes'], 'the command\'s Tip: line is shown');
  const tippedNarrow = readApproval(pane('pane-permission-bash-narrow.txt').replace(/\n date > now\.txt\n(?=╌)/, '\n date > now.txt\n Tip: and more of it\n'));
  assert.deepEqual(tippedNarrow.detail, ['Write current date to now.txt', 'date > now.txt', 'Tip: and more of it']);

  const old = readApproval(pane('pane-permission.txt'));
  assert.deepEqual(old.detail, ['curl -s https://example.com | head -2', 'Fetch example.com and show first two lines'], 'without "This command requires approval"');

  assert.equal(readApproval(pane('pane-ask-two-first.txt')), null, 'a question picker is no approval');
  assert.equal(readApproval(pane('pane-folder-trust.txt')), null, 'nor is the folder-trust question, which has no Yes and No rows');
  assert.equal(readPrompt(pane('pane-permission-bash.txt')).kind, 'approval');
  assert.equal(readPrompt(pane('pane-ask-two-first.txt')).kind, 'question');
  assert.equal(readPrompt(pane('pane-done.txt')), null);
});

test('codex\'s approval, as codex 0.167 words it, with the shortcut after each option left out of the label', () => {
  const screen = [
    'stand-in codex', '',
    'Would you like to run the following command?', '',
    '  Reason: run the migrations before the tests', '',
    '  $ npm run migrate', '',
    '› 1. Yes, just this once (y)',
    '  2. Yes, and don\'t ask again for this command in this session (a)',
    '  3. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');
  const approval = readApproval(screen);
  assert.equal(approval.agent, 'codex');
  assert.equal(approval.what, null);
  assert.deepEqual(approval.detail, ['Reason: run the migrations before the tests', '', '$ npm run migrate'], 'as drawn, its blank line kept');
  assert.deepEqual([approval.options[approval.approve].label, approval.options[approval.deny].label], ['Yes, just this once', 'No, and tell Codex what to do differently']);
  assert.ok(matchApproval(approval, { key: approval.key }).ok);
  assert.equal(matchApproval(approval, { key: readApproval(screen.replace('npm run migrate', 'rm -rf /')).key }).why, 'other-approval');
  // One space more inside the command is another command: the key is the screen's text as it is, not squashed.
  const spaced = readApproval(screen.replace('npm run migrate', 'npm run  migrate'));
  assert.notEqual(spaced.key, approval.key);
  assert.equal(matchApproval(spaced, { key: approval.key }).why, 'other-approval');
});

// The in-memory stand-in picker as a pane: capture draws it, keys press it, and each key is kept.
function paneOf(spec, { after } = {}) {
  const picker = createPicker(spec);
  const pressed = [];
  return {
    picker,
    pressed,
    io: {
      capture: async () => picker.render(),
      keys: async (...keys) => {
        for (const k of keys) {
          pressed.push(k);
          picker.press(k);
          after?.(k, picker);
        }
      },
      literal: async (text) => {
        pressed.push(`text:${text}`);
        picker.type(text);
      },
      sleep: async () => {},
      waitMs: 50,
    },
  };
}

const TWO = { questions: [{ ...COLOUR, header: 'Colour' }, { ...SIZE, header: 'Size' }] };

test('answering two questions: each pick, then Submit answers on the review, checking the screen at each step', async () => {
  const { io, picker, pressed } = paneOf(TWO);
  const done = await answerQuestions(io, [{ ...COLOUR, pick: 1 }, { ...SIZE, pick: 2 }]);
  assert.deepEqual(picker.state.done, { answers: ['Green', 'Large'] });
  assert.deepEqual(pressed, ['Down', 'Enter', 'Down', 'Down', 'Enter', 'Enter']);
  assert.equal(done.moves, 3);
});

test('two long questions behind the gutter are answered and submitted', async () => {
  // The stand-in draws its own description under each label.
  const own = (q) => ({ ...q, descriptions: q.options.map((o) => `${o} is one of the options`) });
  const scope = own(SCOPE);
  const prep = own(PREP);
  const { io, picker } = paneOf({ gutter: 100, questions: [{ ...scope, header: 'Scope' }, { ...prep, header: 'Prep' }] });
  await answerQuestions(io, [{ ...scope, pick: 1 }, { ...prep, pick: 0 }]);
  assert.deepEqual(picker.state.done, { answers: ['Shed and fence', 'Note it, you sand (Recommended)'] });
});

test('a highlight left on another row is counted from, not from the first', async () => {
  const { io, picker, pressed } = paneOf(TWO);
  picker.press('Down');
  picker.press('Down');
  await answerQuestions(io, [{ ...COLOUR, pick: 0 }, { ...SIZE, pick: 0 }]);
  assert.deepEqual(picker.state.done, { answers: ['Red', 'Small'] });
  assert.deepEqual(pressed, ['Up', 'Up', 'Enter', 'Enter', 'Enter']);
});

test('one question: its pick is the answer, with no review', async () => {
  const { io, picker, pressed } = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  await answerQuestions(io, [{ ...COLOUR, pick: 2 }]);
  assert.deepEqual(picker.state.done, { answers: ['Blue'] });
  assert.deepEqual(pressed, ['Down', 'Down', 'Enter']);
});

test('nothing is typed when the pane shows another question, other options, or no picker', async () => {
  const { io, pressed } = paneOf(TWO);
  await assert.rejects(answerQuestions(io, [{ ...SIZE, pick: 0 }, { ...COLOUR, pick: 0 }]), (err) => err instanceof Refusal && err.why === 'other-question');
  await assert.rejects(answerQuestions(io, [{ ...COLOUR, options: ['Red', 'Blue'], pick: 0 }, { ...SIZE, pick: 0 }]), { why: 'other-options' });
  await assert.rejects(answerQuestions(io, [{ ...COLOUR, pick: 0 }]), { why: 'other-question' }, 'the picker asks two, the page answers one');
  assert.deepEqual(pressed, []);

  const answered = { capture: async () => pane('pane-ask-answered.txt'), keys: async () => assert.fail('typed'), sleep: async () => {}, waitMs: 10 };
  await assert.rejects(answerQuestions(answered, [{ ...COLOUR, pick: 0 }]), (err) => err.why === 'no-picker' && /shows no question now/.test(err.message));
});

test('a picker that changes under the answer stops it, and says how far it got', async () => {
  // Someone in the TUI tab answers the second question first: the screen after the first pick is the review.
  const { io, pressed } = paneOf(TWO, {
    after: (k, picker) => {
      if (k === 'Enter' && picker.state.tab === 1) {
        picker.state.picks[1] = 0;
        picker.state.tab = 2;
        picker.state.at = 0;
      }
    },
  });
  await assert.rejects(answerQuestions(io, [{ ...COLOUR, pick: 0 }, { ...SIZE, pick: 1 }]), (err) => err.why === 'other-question' && err.typed === 1 && /1 answered in the terminal/.test(err.message));
  assert.deepEqual(pressed, ['Enter'], 'no key after the screen stopped matching');

  // A highlight that does not land where the moves should put it.
  const stuck = paneOf(TWO, { after: (k, picker) => { if (k === 'Down') picker.state.at = 0; } });
  await assert.rejects(answerQuestions(stuck.io, [{ ...COLOUR, pick: 2 }, { ...SIZE, pick: 0 }]), { why: 'not-moved' });
  assert.deepEqual(stuck.pressed, ['Down', 'Down'], 'no Enter on a row it did not mean');
});

test('approving and denying claude\'s permission dialog, and refusing a different one', async () => {
  const spec = { approval: { title: 'Do you want to proceed?', what: 'Write current date to now.txt', command: 'date > now.txt' } };
  const shown = readApproval(createPicker(spec).render());
  const approve = paneOf(spec);
  assert.deepEqual(await answerApproval(approve.io, { decision: 'approve', key: shown.key }), { moves: 0, agent: 'claude' });
  assert.deepEqual(approve.picker.state.done, { approval: 'Yes' });
  assert.deepEqual(approve.pressed, ['Enter']);

  const deny = paneOf(spec);
  await answerApproval(deny.io, { decision: 'deny', key: shown.key });
  assert.deepEqual(deny.picker.state.done, { approval: 'No' });
  assert.deepEqual(deny.pressed, ['Down', 'Down', 'Enter']);

  const other = paneOf({ approval: { ...spec.approval, command: 'rm -rf build' } });
  await assert.rejects(answerApproval(other.io, { decision: 'approve', key: shown.key }), { why: 'other-approval' });
  assert.deepEqual(other.pressed, [], 'a stale approval sends no key, Enter least of all');
});

test('an approval too long for the page to show in full is answered in the TUI tab alone, and a clipped part counts', async () => {
  const codex = (command) => [
    'Would you like to run the following command?', '',
    ...Array.from({ length: 31 }, (_, i) => `  Reason line ${i + 1}`),
    `  $ ${command}`, '',
    '› 1. Yes, proceed (y)',
    '  3. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');
  const long = readApproval(codex('npm test'));
  assert.equal(long.complete, false, 'more lines than the page shows');
  assert.equal(long.detail.length, 30, 'the command, the 33rd line, is not among them');
  assert.equal(matchApproval(long, { key: long.key }).why, 'incomplete');
  // The part the page never showed still tells two approvals apart.
  assert.notEqual(readApproval(codex('rm -rf /')).key, long.key);
  const wide = readApproval(codex(`echo ${'x'.repeat(400)}`).replace(/ {2}Reason line (?:[2-9]|[12][0-9]|3[01])\n/g, ''));
  assert.equal(wide.complete, false, 'a line longer than the page keeps');
});

test("real codex 0.167's approval reads with its own options, and the page keeps its wrapped reason whole", async () => {
  const fs = await import('node:fs');
  const chat = (await import('../console/public/chatThread.cjs')).default;
  // Captured from codex 0.167 in plan mode's read-only sandbox, asked to write a file.
  const screen = readApproval(fs.readFileSync(new URL('../shared/__fixtures__/pane-codex-approval.txt', import.meta.url), 'utf8'));
  assert.equal(screen.agent, 'codex');
  assert.equal(screen.title, 'Would you like to run the following command?');
  assert.deepEqual(screen.options.map((o) => o.label.slice(0, 20)), ['Yes, proceed', "Yes, and don't ask a", 'No, and tell Codex w']);
  assert.equal(screen.approve, 0, 'just this once, never the "don\'t ask again" row');
  assert.equal(screen.deny, 2);
  assert.equal(screen.highlighted, 0);
  assert.deepEqual(chat.approvalText(screen).lines, [
    'Environment: local',
    '',
    '$ echo hi > hello-from-chat.txt',
    'Reason: May I run the requested command outside the sandbox to create hello-from-chat.txt?',
  ]);
});

test('a message gets no Enter when a prompt is on screen, before its text or as it went in', async () => {
  const approval = createPicker({ approval: { title: 'Do you want to proceed?', what: 'Write the date', command: 'date > now.txt' } }).render();
  const clear = '╭───╮\n│ > │\n╰───╯\n  ? for shortcuts';
  const io = (screens) => {
    const done = [];
    return { done, capture: async () => screens.shift() ?? clear, type: async (t) => { done.push(`type ${t}`); }, enter: async () => { done.push('Enter'); } };
  };
  const plain = io([clear, clear]);
  assert.deepEqual(await typeMessage(plain, 'hi'), { sent: true });
  assert.deepEqual(plain.done, ['type hi', 'Enter']);
  const open = io([approval]);
  assert.deepEqual(await typeMessage(open, 'hi'), { sent: false, kind: 'approval', typed: false });
  assert.deepEqual(open.done, [], 'nothing typed into it');
  // The approval came up between the first read and the Enter: the text is in, the Enter is not.
  const race = io([clear, approval]);
  assert.deepEqual(await typeMessage(race, 'hi'), { sent: false, kind: 'approval', typed: true });
  assert.deepEqual(race.done, ['type hi'], 'no Enter, which would have approved it');
  const unread = { capture: async () => { throw new Error('no server running'); }, type: async () => assert.fail('typed'), enter: async () => assert.fail('entered') };
  await assert.rejects(typeMessage(unread, 'hi'), /no server running/);
  // Read before, not after: the text is in, so it says so, and no Enter goes after it.
  let reads = 0;
  const lost = { done: [], capture: async () => { if (reads++) throw new Error('tmux busy'); return clear; }, type: async () => { lost.done.push('type'); }, enter: async () => { lost.done.push('Enter'); } };
  assert.deepEqual(await typeMessage(lost, 'hi'), { sent: false, kind: null, typed: true });
  assert.deepEqual(lost.done, ['type']);
  // The Enter itself failed: the text is in, unsent, and says so, so nothing types it again.
  const noEnter = { done: [], capture: async () => clear, type: async () => { noEnter.done.push('type'); }, enter: async () => { throw new Error('tmux gone'); } };
  assert.deepEqual(await typeMessage(noEnter, 'hi'), { sent: false, kind: null, typed: true });
  assert.deepEqual(noEnter.done, ['type']);
});

test('the page shows every line of an approval it lets the person answer', async () => {
  const chat = (await import('../console/public/chatThread.cjs')).default;
  const screen = [
    'Would you like to run the following command?', '',
    ...['  Environment: local', '  Cwd: /tmp/fx/repo', '  Network: off', '  Sandbox: none', '  Timeout: 60s', '  $ rm -rf build'],
    '',
    '› 1. Yes, proceed (y)',
    '  3. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');
  const approval = readApproval(screen);
  assert.equal(approval.complete, true, 'six lines: the most the page shows');
  const { lines } = chat.approvalText(approval);
  assert.equal(lines.length, 6);
  assert.ok(lines.includes('$ rm -rf build'), 'the command, its sixth line, is shown: Approve answers nothing the page hid');
});

test('a menu typeMessage does not know, such as claude\'s folder trust, gets no message and no Enter', async () => {
  const trust = [
    ' Do you trust the files in this folder?', '', ' /tmp/fx/repo', '',
    ' ❯ 1. Yes, proceed', '   2. No, exit', '', ' Enter to confirm · Esc to exit',
  ].join('\n');
  const codexTrust = ['  Do you trust the contents of this directory?', '', '› 1. Yes, continue', '  2. No, quit', '', '  Press enter to continue'].join('\n');
  for (const screen of [trust, codexTrust]) {
    const done = [];
    const io = { capture: async () => screen, type: async () => done.push('type'), enter: async () => done.push('Enter') };
    assert.deepEqual(await typeMessage(io, 'hi'), { sent: false, kind: 'menu', typed: false });
    assert.deepEqual(done, []);
  }
});

test('a message that starts with a number is not taken for a menu, in the input box or echoed', async () => {
  // claude's input box and its echo of a sent message both start with ❯, as a highlighted menu row does.
  const rule = '─'.repeat(60);
  const before = [' ❯ 1. Fix the retry', '   2. Add a test', '', ' ● Done both.', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
  const typedIn = before.replace(/^❯ $/m, '❯ 1. Ship it');
  const screens = [before, typedIn];
  const done = [];
  const io = { capture: async () => screens.shift() ?? typedIn, type: async () => done.push('type'), enter: async () => done.push('Enter') };
  assert.deepEqual(await typeMessage(io, '1. Ship it'), { sent: true });
  assert.deepEqual(done, ['type', 'Enter']);
});

test('the input box is empty when only dim text follows its mark, as claude and codex draw it', () => {
  // From real captures with colours (tmux capture-pane -e -p), claude 2.1.328 and codex 0.167.
  const rule = `\x1b[38;5;244m${'─'.repeat(60)}\x1b[39m`;
  const footer = '\x1b[39m  \x1b[38;5;220m⏵⏵\x1b[39m \x1b[38;5;220mauto mode on\x1b[38;5;246m (shift+tab to cycle)\x1b[39m';
  // The session's status line under claude's box starts with codex's mark: it is not the box.
  const status = '\x1b[39m  \x1b[38;5;246m› \x1b[36m/tmp/fx/repo\x1b[38;5;246m ⎇ [\x1b[35mwoodshed/x\x1b[38;5;246m]';
  const claude = (box) => [rule, box, `\x1b[0m${rule}`, status, footer].join('\n');
  assert.equal(composerEmpty(claude('\x1b[39m❯ \x1b[2mTry\x1b[0m\x1b[39m\x1b[49m \x1b[2m"fix typecheck errors"'), 'claude'), true, 'its suggestion, dim');
  assert.equal(composerEmpty(claude('\x1b[39m❯ hello draft'), 'claude'), false, 'a draft');
  assert.equal(composerEmpty(claude('\x1b[39m❯ hello \x1b[2mand a dim tail'), 'claude'), false, 'a draft with a suggestion after it');
  const codex = (box) => [box, '\x1b[0m\x1b[39m\x1b[49m', '  \x1b[38;5;223mGPT-6.2-Sol default\x1b[39m · /tmp/fx/repo'].join('\n');
  assert.equal(composerEmpty(codex('\x1b[1m›\x1b[0m\x1b[39m\x1b[49m \x1b[2mAsk Codex to do anything'), 'codex'), true, 'its placeholder, dim');
  assert.equal(composerEmpty(codex('\x1b[1m›\x1b[0m\x1b[39m\x1b[49m hello draft'), 'codex'), false);
  // codex's folder-trust menu: a highlighted row, no input box.
  const trust = ['  decision will be saved.', '\x1b[1;7m› 1. Trust and continue', '\x1b[0m\x1b[39m\x1b[49m  2. Back to Agent Command Center', '  \x1b[1menter\x1b[0;2m continue · \x1b[0;1mesc\x1b[0;2m back'].join('\n');
  assert.equal(composerEmpty(trust, 'codex'), null);
});

test('a draft that starts with a number, or has a blank line in it, still counts as text in the box', () => {
  const rule = `\x1b[38;5;244m${'─'.repeat(60)}\x1b[39m`;
  const footer = '  ⏵⏵ auto mode on (shift+tab to cycle)';
  // A numbered draft is the box, not a menu: no key hint under it.
  assert.equal(composerEmpty([rule, '❯ 1. note to self', rule, footer].join('\n'), 'claude'), false);
  // Text below a blank line in claude's box, to its closing rule.
  assert.equal(composerEmpty([rule, '❯ ', '', 'the rest of a draft', rule, footer].join('\n'), 'claude'), false);
  assert.equal(composerEmpty([rule, '❯ \x1b[2mTry "x"\x1b[0m', rule, footer].join('\n'), 'claude'), true);
  // codex's box, to its footer: a blank line in the draft does not end it.
  const codexFooter = '  GPT-6.2-Sol default · /tmp/fx/repo';
  const box = '\x1b[1m›\x1b[0m ';
  assert.equal(composerEmpty([`${box}1. first point`, '', '  second point', '', codexFooter].join('\n'), 'codex'), false);
  assert.equal(composerEmpty([box, '', 'more of it', '', codexFooter].join('\n'), 'codex'), false);
  assert.equal(composerEmpty([`${box}\x1b[2mAsk Codex to do anything\x1b[0m`, '', codexFooter].join('\n'), 'codex'), true);
  // The review's case: a draft whose own line is a bare `›`. Only the bold mark starts the box, so the draft counts.
  assert.equal(composerEmpty([`${box}first line`, '›', '', codexFooter].join('\n'), 'codex'), false);
  // A plain `›` that is no box at all, and two boxes at once: nothing certain, so no box.
  assert.equal(composerEmpty(['› looks like one', '', codexFooter].join('\n'), 'codex'), null);
  // An earlier frame of the box over it, in the scrollback a long draft needs read: the lowest is the box.
  assert.equal(composerText([`${box}an old frame`, '', `${box}two`, '', codexFooter].join('\n'), 'codex'), 'two');
  // A screen with no box at all.
  assert.equal(composerEmpty('stand-in\n\nnothing here', 'claude'), null);
});

test('a message gets its Enter only if the box holds just its text: someone typing in the TUI tab meanwhile stops it', async () => {
  const clear = '╭───╮\n│ > │\n╰───╯\n  ? for shortcuts';
  const run = async (box) => {
    const done = [];
    const io = { capture: async () => clear, type: async () => done.push('type'), enter: async () => done.push('Enter'), box: async () => box };
    return { result: await typeMessage(io, 'ship   it now'), done };
  };
  assert.deepEqual(await run('ship it now'), { result: { sent: true }, done: ['type', 'Enter'] }, 'whitespace as the box wraps it');
  // The review's case: a placeholder from another paste, with a short line typed: not this send's, no Enter.
  assert.deepEqual(await run('[Pasted text #1 +2 lines]'), { result: { sent: false, kind: 'box', typed: true }, done: ['type'] });
  // Their half-typed note, then the message: both in the box, so no Enter, which would send their note.
  assert.deepEqual(await run('my note ship it now'), { result: { sent: false, kind: 'box', typed: true }, done: ['type'] });
  assert.deepEqual(await run(null), { result: { sent: false, kind: 'box', typed: true }, done: ['type'] }, 'no box found: no Enter');
});

test('Chat shows a command as drawn: two that differ only in their indentation look different, as they are', async () => {
  const chat = (await import('../console/public/chatThread.cjs')).default;
  // The review's case: a quoted Python program whose body is indented differently.
  const codex = (body) => [
    'Would you like to run the following command?', '',
    '  Reason: check the counts',
    '',
    `  $ python3 -c "`,
    '  for n in range(3):',
    ...body,
    '  "',
    '',
    '› 1. Yes, proceed (y)',
    '  3. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');
  const inLoop = readApproval(codex(['      print(n)', '      run(n)']));
  const after = readApproval(codex(['      print(n)', '  run(n)']));
  assert.notEqual(inLoop.key, after.key);
  const shown = (a) => chat.approvalText(a).lines.join('\n');
  assert.notEqual(shown(inLoop), shown(after), 'the person sees which one they approve');
  assert.match(shown(inLoop), /for n in range\(3\):\n {4}print\(n\)\n {4}run\(n\)/);
  assert.match(shown(after), /for n in range\(3\):\n {4}print\(n\)\nrun\(n\)/);
});

test('a folded paste never counts as the text just sent: a placeholder says nothing of whose paste it is', async () => {
  const { holdsOnly } = await import('./panePrompt.mjs');
  const sevenLines = Array.from({ length: 7 }, (_, i) => `line ${i + 1} of a long message`).join('\n');
  // statusd types so no agent folds the text (statusd typingSteps): a placeholder in the box is someone else's paste,
  // even one whose count matches, as the review showed.
  assert.equal(holdsOnly('[Pasted text #1 +6 lines]', sevenLines), false, 'same count, still not this one');
  assert.equal(holdsOnly('[Pasted Content 1200 chars]', 'x'.repeat(1200)), false);
  assert.equal(holdsOnly(sevenLines.replace(/\n/g, '\n  '), sevenLines), true, 'the text itself, as the box wraps it');
  assert.equal(holdsOnly('ship it now', 'ship   it now'), true);
});

test('a claude box under a titled rule is found, and a row of dashes typed into a draft is not its closing rule', () => {
  // The repo's real capture: claude's rule over its box carries the session's title.
  const done = fs.readFileSync(new URL('../shared/__fixtures__/pane-done.txt', import.meta.url), 'utf8');
  assert.equal(composerEmpty(done, 'claude'), true);
  // With colours, claude's rules are grey (38;5;244); dashes typed into a draft are not.
  const grey = (t) => `\x1b[38;5;244m${t}\x1b[39m`;
  const titled = grey(`${'─'.repeat(40)} Fix the retry ─`);
  const rule = grey('─'.repeat(60));
  const footer = '  ⏵⏵ auto mode on (shift+tab to cycle)';
  assert.equal(composerEmpty([titled, '❯ \x1b[2mTry "x"\x1b[0m', rule, footer].join('\n'), 'claude'), true, 'under a titled rule');
  // The review's case: an empty first row, a draft row of 20 dashes, draft text under it, then the real closing rule.
  const hidden = [titled, '❯ ', '─'.repeat(20), 'the hidden rest of a draft', rule, footer].join('\n');
  assert.equal(composerEmpty(hidden, 'claude'), false, 'the draft\'s dashes do not close the box');
  assert.match(composerText(hidden, 'claude'), /the hidden rest of a draft/);
});

test('a message typed onto a box hiding a draft under a row of dashes gets no Enter', async () => {
  const grey = (t) => `\x1b[38;5;244m${t}\x1b[39m`;
  const rule = grey('─'.repeat(60));
  const screen = (first) => [rule, `❯ ${first}`, '─'.repeat(20), 'the hidden rest of a draft', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
  const done = [];
  const io = {
    capture: async () => screen('hi there').replace(/\x1b\[[0-9;]*m/g, ''),
    type: async () => done.push('type'),
    enter: async () => done.push('Enter'),
    box: async () => composerText(screen('hi there'), 'claude'),
  };
  assert.deepEqual(await typeMessage(io, 'hi there'), { sent: false, kind: 'box', typed: true });
  assert.deepEqual(done, ['type'], 'no Enter: it would send the hidden draft too');
});

test('the box is read again while the agent is still drawing the text, and not when it holds anything else', async () => {
  const clear = '╭───╮\n│ > │\n╰───╯\n  ? for shortcuts';
  const run = async (boxes) => {
    const done = [];
    const io = { capture: async () => clear, type: async () => done.push('type'), enter: async () => done.push('Enter'),
      box: async () => (boxes.length > 1 ? boxes.shift() : boxes[0]), sleep: async () => {}, settleMs: 50 };
    return { result: await typeMessage(io, 'ship it now'), done };
  };
  // claude draws the keys a moment after them (measured): empty, then part, then all of it.
  assert.deepEqual(await run(['', 'ship', 'ship it now']), { result: { sent: true }, done: ['type', 'Enter'] });
  // Someone else's text: refused at once, not waited on.
  assert.deepEqual(await run(['my note ship it now']), { result: { sent: false, kind: 'box', typed: true }, done: ['type'] });
  // Never drawn in time: no Enter.
  assert.deepEqual(await run(['']), { result: { sent: false, kind: 'box', typed: true }, done: ['type'] });
});

test('a long draft that runs off the top of the screen is read whole from the scrollback', () => {
  const grey = (t) => `\x1b[38;5;244m${t}\x1b[39m`;
  const rule = grey('─'.repeat(60));
  const lines = Array.from({ length: 150 }, (_, i) => `item ${i + 1}`);
  // An earlier frame of the box higher up in the scrollback, then the box now, as capture-pane -S shows them.
  const capture = [rule, '❯ \x1b[2mTry "x"\x1b[0m', rule, '● Done.', '', rule, `❯ ${lines[0]}`, ...lines.slice(1).map((l) => `  ${l}`), rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
  assert.equal(composerText(capture, 'claude'), lines.join(' '));
});

test('a stale answer never picks a shorter option whose label starts the one it was given', () => {
  const picker = (rows) => ['─'.repeat(60), ' ☐ Deploy', '', 'Where should it go?', '', ...rows, '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  const want = { question: 'Where should it go?', options: ['Deploy to staging now', 'Wait'] };
  // The screen offers "Deploy to staging" (another, shorter option) where "Deploy to staging now" was shown.
  const other = readQuestionPicker(picker(['❯ 1. Deploy to staging', '  2. Wait']));
  assert.equal(matchQuestion(other, want).why, 'other-options');
  assert.ok(matchQuestion(readQuestionPicker(picker(['❯ 1. Deploy to staging now', '  2. Wait'])), want).ok);
});

test('a label claude wrapped at a word matches the one given whole, and another with the same first line does not', () => {
  // From a real capture: the long label wraps at a word, well short of the pane's edge, and its description follows,
  // indented alike.
  const screen = readQuestionPicker(fs.readFileSync(new URL('../shared/__fixtures__/pane-ask-wrapped.txt', import.meta.url), 'utf8'));
  const question = 'Which deployment strategy should we use for the console?';
  const label = 'Blue-green deployment behind the load balancer with an automatic rollback when health checks fail';
  // Each option's description, as the agent's record holds it: what tells the label's wrapped lines from it.
  const descriptions = [
    'Run two environments and switch traffic at the load balancer, rolling back automatically on failed health checks.',
    'Replace instances gradually, a few at a time, without a second full environment.',
  ];
  assert.ok(matchQuestion(screen, { question, options: [label, 'Rolling update'], descriptions }).ok);
  // With no descriptions, its description lines could be the rest of a longer label: not answered here.
  assert.equal(matchQuestion(screen, { question, options: [label, 'Rolling update'] }).why, 'other-options');
  assert.equal(matchQuestion(screen, { question, options: ['Blue-green deployment behind the load balancer with an automatic', 'Rolling update'] }).why, 'other-options', 'nor the first line alone');
  // The review's case: the same first line, and another end.
  const other = 'Blue-green deployment behind the load balancer with an automatic rollback when health checks pass';
  assert.equal(matchQuestion(screen, { question, options: [other, 'Rolling update'], descriptions }).why, 'other-options');
  // A label that is only the first line of the one on screen: what follows it is not its description.
  const firstLine = 'Blue-green deployment behind the load balancer with an automatic';
  assert.equal(matchQuestion(screen, { question, options: [firstLine, 'Rolling update'], descriptions }).why, 'other-options');
});

// Claude Code 2.1.335, captured: a typed answer, a multi-select question turned on and off, its Next, and the review.
const CRUST = { question: 'Which crust?', options: ['Thin', 'Thick'], descriptions: ['Thin crust.', 'Thick crust.'] };
const TOPPINGS = { question: 'Which toppings?', options: ['Cheese', 'Olives', 'Mushrooms'], descriptions: ['Add cheese.', 'Add olives.', 'Add mushrooms.'], multiSelect: true };
const RED_BLUE = { question: 'Which colour do you prefer: red or blue?', options: ['Red', 'Blue'], descriptions: ['You prefer red.', 'You prefer blue.'] };

test('the row an answer is typed into is read apart from the options, before and after the text goes in', () => {
  const empty = readQuestionPicker(pane('pane-ask-type-highlighted.txt'));
  assert.deepEqual(empty.options.map((o) => o.label), ['Red', 'Blue']);
  assert.deepEqual(empty.own, { n: 3, typed: false, text: '', highlighted: true, chosen: false });
  assert.equal(empty.highlighted, 2, 'the highlight on the own row is counted after the options');
  assert.equal(empty.next, null);
  assert.ok(matchQuestion(empty, RED_BLUE).ok);

  const typed = readQuestionPicker(pane('pane-ask-typed.txt'));
  assert.deepEqual(typed.options.map((o) => o.label), ['Red', 'Blue'], 'the text typed is no option');
  assert.equal(typed.own.typed, true);
  assert.equal(typed.own.text, 'Green, but a dark one, like forest');
  assert.ok(matchQuestion(typed, { ...RED_BLUE, text: 'Green, but a dark one, like forest' }).ok, 'its own text, typed');
  assert.equal(matchQuestion(typed, RED_BLUE).why, 'other-options', 'text typed in the TUI tab is not this answer\'s');
  assert.equal(matchQuestion(typed, { ...RED_BLUE, text: 'Green' }).why, 'other-options');

  const wrapped = readQuestionPicker(pane('pane-ask-typed-wrapped.txt'));
  assert.equal(wrapped.own.text, 'Neither: a stuffed crust with mozzarella in the rim, baked a little longer than usual so the bottom is crisp and the edges brown nicely', 'with the line it wrapped onto');
  assert.deepEqual(wrapped.tabs.questions.map((q) => q.answered), [true, false]);
});

test('a multi-select question: its checkboxes, its own row, and its Next row with no number', () => {
  const first = readQuestionPicker(pane('pane-ask-multi-first.txt'));
  assert.equal(first.multiSelect, true);
  assert.equal(first.question, 'Which toppings?');
  assert.deepEqual(first.options.map((o) => [o.label, o.chosen]), [['Cheese', false], ['Olives', false], ['Mushrooms', false]]);
  assert.deepEqual(first.own, { n: 4, typed: false, text: '', highlighted: false, chosen: false });
  assert.deepEqual(first.next, { label: 'Next', highlighted: false });
  assert.equal(first.rows.length, 5);
  assert.equal(first.highlighted, 0);
  assert.ok(matchQuestion(first, TOPPINGS).ok);
  assert.equal(matchQuestion(first, { ...TOPPINGS, multiSelect: false }).why, 'multi-select');
  assert.equal(matchQuestion(readQuestionPicker(pane('pane-ask-typed-wrapped.txt')), { ...CRUST, multiSelect: true }).why, 'other-options');

  const toggled = readQuestionPicker(pane('pane-ask-multi-toggled.txt'));
  assert.deepEqual(toggled.options.map((o) => o.chosen), [true, false, true], 'a ticked box is a chosen option');
  assert.equal(toggled.highlighted, 2);

  const typed = readQuestionPicker(pane('pane-ask-multi-typed.txt'));
  assert.deepEqual(typed.own, { n: 4, typed: true, text: 'pineapple', highlighted: true, chosen: true }, 'not the Next under it');
  assert.ok(matchQuestion(typed, { ...TOPPINGS, picks: [0, 2], text: 'pineapple' }).ok);

  const next = readQuestionPicker(pane('pane-ask-multi-next.txt'));
  assert.deepEqual(next.next, { label: 'Next', highlighted: true });
  assert.equal(next.highlighted, 4);
  assert.deepEqual(planMoves(next, 0), ['Up', 'Up', 'Up', 'Up']);

  const one = readQuestionPicker(pane('pane-ask-multi-one-submit.txt'));
  assert.deepEqual(one.next, { label: 'Submit', highlighted: true }, 'the only question\'s Next says Submit');
  assert.deepEqual(one.tabs, { questions: [{ name: 'Days', answered: true }], submit: true });
});

test('the review shows a multi-select\'s options and the text typed, after commas', () => {
  const review = readQuestionPicker(pane('pane-ask-multi-review.txt'));
  const wants = [
    { ...TOPPINGS, picks: [2, 0], text: 'pineapple' },
    { ...CRUST, text: 'Neither: a stuffed crust with mozzarella in the rim, baked a little longer than usual so the bottom is crisp and the edges brown nicely' },
  ];
  assert.equal(answerText(wants[0]), 'Cheese, Mushrooms, pineapple', 'in the options\' order, whatever order they were sent in');
  assert.ok(matchReview(review, wants).ok);
  assert.equal(matchReview(review, [{ ...wants[0], picks: [0] }, wants[1]]).why, 'other-answers');
  assert.equal(matchReview(review, [wants[0], { ...CRUST, pick: 0 }]).why, 'other-answers');
});

// For the stand-in picker, which draws each option's description as `<label> is one of the options`.
const STAND_IN_TOPPINGS = { ...TOPPINGS, descriptions: TOPPINGS.options };
const STAND_IN_CRUST = { ...CRUST, descriptions: CRUST.options };
const PIZZA = { questions: [{ ...STAND_IN_TOPPINGS, header: 'Toppings' }, { ...STAND_IN_CRUST, header: 'Crust' }] };

test('an answer of the person\'s own: moved onto Type something, typed as text, checked on screen, then Enter', async () => {
  const { io, picker, pressed } = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  await answerQuestions(io, [{ ...COLOUR, text: 'Teal, if there is one' }]);
  assert.deepEqual(picker.state.done, { answers: ['Teal, if there is one'] });
  assert.deepEqual(pressed, ['Down', 'Down', 'Down', 'text:Teal, if there is one', 'Enter']);

  // A terminal that types no text as it is (Herdr) takes none: an Enter in it would answer early.
  const herdr = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  delete herdr.io.literal;
  await assert.rejects(answerQuestions(herdr.io, [{ ...COLOUR, text: 'Teal' }]), { why: 'no-typing' });
  assert.deepEqual(herdr.pressed, []);

  // Text that does not show where it went: nothing more is pressed.
  const lost = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  lost.io.literal = async () => {};
  await assert.rejects(answerQuestions(lost.io, [{ ...COLOUR, text: 'Teal' }]), { why: 'not-typed' });
  assert.deepEqual(lost.pressed, ['Down', 'Down', 'Down'], 'no Enter after text it did not see');
});

test('a multi-select question: each option turned on, the text typed, Next, then the next question and the review', async () => {
  const { io, picker, pressed } = paneOf(PIZZA);
  const done = await answerQuestions(io, [{ ...STAND_IN_TOPPINGS, picks: [2, 0], text: 'pineapple' }, { ...STAND_IN_CRUST, pick: 1 }]);
  assert.deepEqual(picker.state.done, { answers: ['Cheese, Mushrooms, pineapple', 'Thick'] });
  assert.deepEqual(pressed, ['Enter', 'Down', 'Down', 'Enter', 'Down', 'text:pineapple', 'Down', 'Enter', 'Down', 'Enter', 'Enter']);
  assert.equal(done.moves, 5);

  // Options alone, and one already on that should be off.
  const again = paneOf(PIZZA);
  again.picker.press('Enter');
  await answerQuestions(again.io, [{ ...STAND_IN_TOPPINGS, picks: [1] }, { ...STAND_IN_CRUST, text: 'Stuffed' }]);
  assert.deepEqual(again.picker.state.done, { answers: ['Olives', 'Stuffed'] });

  // The only question, multi-select: its Submit row opens the review.
  const one = paneOf({ questions: [{ ...STAND_IN_TOPPINGS, header: 'Toppings' }] });
  await answerQuestions(one.io, [{ ...STAND_IN_TOPPINGS, picks: [0, 1] }]);
  assert.deepEqual(one.picker.state.done, { answers: ['Cheese, Olives'] });
});

test('an option that does not turn on stops the answer before Next', async () => {
  const { io, pressed } = paneOf(PIZZA, { after: (k, picker) => { if (k === 'Enter' && picker.state.tab === 0) picker.state.picks[0] = []; } });
  await assert.rejects(answerQuestions(io, [{ ...STAND_IN_TOPPINGS, picks: [0] }, { ...STAND_IN_CRUST, pick: 0 }]), { why: 'not-picked' });
  assert.deepEqual(pressed, ['Enter']);
});

test('text already in the own row, with the highlight moved to an option: Enter still goes to the own row', async () => {
  // Found in review: typed `Teal` in the TUI tab, arrowed back up to Blue, then sent `Teal` from Chat.
  const { io, picker, pressed } = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  picker.press('Down');
  picker.press('Down');
  picker.press('Down');
  picker.type('Teal');
  picker.press('Up');
  await answerQuestions(io, [{ ...COLOUR, text: 'Teal' }]);
  assert.deepEqual(picker.state.done, { answers: ['Teal'] });
  assert.deepEqual(pressed, ['Down', 'Enter'], 'moved back onto it, nothing typed twice');

  // A multi-select's own row holding the text but turned off is turned on again before Next.
  const multi = paneOf({ questions: [{ ...STAND_IN_TOPPINGS, header: 'Toppings' }] });
  multi.picker.press('Down');
  multi.picker.press('Down');
  multi.picker.press('Down');
  multi.picker.type('basil');
  multi.picker.state.ownOff = true;
  await answerQuestions(multi.io, [{ ...STAND_IN_TOPPINGS, picks: [], text: 'basil' }]);
  assert.deepEqual(multi.picker.state.done, { answers: ['basil'] });
  assert.deepEqual(multi.pressed, ['Enter', 'Down', 'Enter', 'Enter']);
});

test('an answer that reads like the picker\'s own words is text once typed, and a failed send says nothing of it', async () => {
  const { io, picker } = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  await answerQuestions(io, [{ ...COLOUR, text: 'Next' }]);
  assert.deepEqual(picker.state.done, { answers: ['Next'] });

  const failing = paneOf({ questions: [{ ...COLOUR, header: 'Colour' }] });
  failing.io.literal = async (text) => { throw new Error(`Command failed: tmux send-keys -t claude -l ${text}`); };
  await assert.rejects(answerQuestions(failing.io, [{ ...COLOUR, text: 'secret-marker answer' }]),
    (err) => err instanceof Refusal && err.why === 'not-typed' && !/secret-marker/.test(err.message));
  assert.ok(!failing.pressed.includes('Enter'), 'no Enter after text that did not go in');
});

test('a long question whose top scrolled off the visible pane is read from scrollback, and answered ones in scrollback are not', async () => {
  const longText = `Approve the revised plan below? ${'Detailed step covering endpoints, schema, runtime, sandbox and tests. '.repeat(35)}End of plan.`;
  assert.ok(longText.length > 2000 && longText.length < MAX_QUESTION);
  const spec = {
    gutter: 76,
    questions: [{
      question: longText,
      header: 'Plan',
      options: ['Approve as revised (Recommended)', 'Revise'],
    }],
  };
  const picker = createPicker(spec);
  const full = picker.render();
  const visible = full.split('\n').slice(-20).join('\n');
  assert.equal(readQuestionPicker(visible), null, 'the visible slice alone lost the rule and tab line');
  assert.equal(hasPromptBottom(visible, 'claude'), true, 'the visible slice still ends on the picker footer');

  const backs = [];
  const capture = async ({ back = 0 } = {}) => {
    backs.push(back);
    const screen = picker.render();
    return back > 0 ? screen : screen.split('\n').slice(-20).join('\n');
  };
  const captured = await capturePrompt(capture, 'claude');
  const read = readQuestionPicker(captured);
  assert.equal(read.question, longText);
  assert.deepEqual(backs, [0, 400], 'read scrollback only after the visible screen showed the picker bottom');

  const io = {
    capture: () => capturePrompt(capture, 'claude'),
    keys: async (...keys) => { for (const k of keys) picker.press(k); },
    sleep: async () => {},
    waitMs: 50,
  };
  const want = { question: longText, options: spec.questions[0].options, descriptions: spec.questions[0].options.map((o) => `${o} is one of the options`), pick: 0 };
  await answerQuestions(io, [want]);
  assert.deepEqual(picker.state.done, { answers: ['Approve as revised (Recommended)'] });

  // An answered picker left in scrollback above a finished turn never matches again, nor triggers a scrollback read.
  const stale = `${full}\n\n${pane('pane-ask-answered.txt')}`;
  assert.equal(readQuestionPicker(stale), null);
  assert.equal(hasPromptBottom(pane('pane-ask-answered.txt'), 'claude'), false);
  const staleReview = `${pane('pane-ask-two-review.txt')}\n\n${pane('pane-ask-answered.txt')}`;
  assert.equal(readQuestionPicker(staleReview), null);
});

test('a wrapped picker footer, checklist marks, and numbered lines inside the question still parse cleanly', () => {
  const narrow = pane('pane-ask-wrapped.txt').replace(
    'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
    'Enter to select · Tab/Arrow keys to navigate ·\nEsc to cancel',
  );
  const wrapped = readQuestionPicker(narrow);
  assert.equal(wrapped?.step, 'question');
  assert.equal(wrapped.question, 'Which deployment strategy should we use for the console?');
  assert.deepEqual(wrapped.options.map((o) => o.label), [
    'Blue-green deployment behind the load balancer with an automatic',
    'Rolling update',
  ]);

  const withMarks = [
    '─'.repeat(60),
    ' ☐ Plan',
    '',
    '│ Approve the changes?',
    '│ ☐ Add approval gate',
    '│ 1. First blocking item',
    '│ 2. Second blocking item',
    '',
    '❯ 1. Approve',
    '  2. Revise',
    '  3. Type something.',
    '─'.repeat(60),
    '  4. Chat about this',
    '',
    'Enter to select · ↑/↓ to navigate · Esc to cancel',
  ].join('\n');
  const parsed = readQuestionPicker(withMarks);
  assert.equal(parsed?.question, 'Approve the changes? ☐ Add approval gate 1. First blocking item 2. Second blocking item');
  assert.deepEqual(parsed.options.map((o) => o.label), ['Approve', 'Revise']);

  // Numbered list items in an un-guttered question still stay part of the question, not the picker's options.
  const unguttered = withMarks.replace(/^│ /gm, '');
  const parsedPlain = readQuestionPicker(unguttered);
  assert.equal(parsedPlain?.question, 'Approve the changes? ☐ Add approval gate 1. First blocking item 2. Second blocking item');
  assert.deepEqual(parsedPlain.options.map((o) => o.label), ['Approve', 'Revise']);
});

test('a stale approval in scrollback above a live long question never matches or receives Enter', async () => {
  const approvalScreen = createPicker({ approval: { title: 'Do you want to proceed?', what: 'Run it', command: 'date > now.txt' } }).render();
  const staleKey = readApproval(approvalScreen, 'claude').key;
  const longText = `Approve the revised plan below? ${'Detailed step covering endpoints, schema, runtime, sandbox and tests. '.repeat(35)}End.`;
  const questionScreen = createPicker({ gutter: 76, questions: [{ question: longText, header: 'Plan', options: ['Approve', 'Revise'] }] }).render();
  const combined = `${approvalScreen}\n\n${questionScreen}`;
  const visible = questionScreen.split('\n').slice(-20).join('\n');

  assert.equal(readApproval(combined, 'claude'), null, 'an approval left in scrollback above a live question is not live');
  assert.equal(hasPromptBottom(visible, 'claude', 'approval'), false, 'a question bottom does not trigger scrollback for an approval');

  const backs = [];
  const pressed = [];
  const capture = async ({ back = 0 } = {}) => {
    backs.push(back);
    return back > 0 ? combined : visible;
  };
  await assert.rejects(
    answerApproval({
      capture: () => capturePrompt(capture, 'claude', { kind: 'approval' }),
      keys: async (...keys) => { pressed.push(...keys); },
      agent: 'claude',
      sleep: async () => {},
      waitMs: 50,
    }, { decision: 'approve', key: staleKey }),
    { why: 'no-approval' },
  );
  assert.deepEqual(backs, [0], 'no scrollback read when answering an approval over a question');
  assert.deepEqual(pressed, [], 'never presses Enter onto the live question picker');
});

test('a screen question past MAX_QUESTION never matches a truncated 8000-character transcript entry', () => {
  const full = `${'word '.repeat(1700)}tail`;
  assert.ok(full.length > MAX_QUESTION);
  const screen = readQuestionPicker([
    '─'.repeat(60),
    ' ☐ Plan',
    '',
    `│ ${full}`,
    '',
    '❯ 1. Approve',
    '  2. Revise',
    '  3. Type something.',
    '─'.repeat(60),
    '  4. Chat about this',
    '',
    'Enter to select · ↑/↓ to navigate · Esc to cancel',
  ].join('\n'));
  assert.equal(matchQuestion(screen, { question: full.slice(0, MAX_QUESTION), options: ['Approve', 'Revise'] }).why, 'other-question');
});

// Claude Code 2.1.341's permission dialog: its key hint is `tab to amend · ctrl+x r to report unwanted prompt · esc to
// cancel`, and a rule with the session's name closes it. Read as before; a question picker's `Enter to select · … · Esc to
// cancel` is still no approval's.
test('claude 2.1.341\'s permission dialog is read, its key hint now last and in lower case', () => {
  const screen = readApproval(pane('pane-permission-bash-2.1.341.txt'), 'claude');
  assert.equal(screen.what, 'Bash command');
  assert.equal(screen.title, 'Do you want to proceed?');
  assert.equal(screen.complete, true);
  assert.deepEqual(screen.options.map((o) => o.label), ['Yes', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No']);
  assert.equal(screen.options[screen.approve].label, 'Yes');
  assert.equal(screen.options[screen.deny].label, 'No');
  assert.equal(hasPromptBottom(pane('pane-permission-bash-2.1.341.txt'), 'claude', 'approval'), true);
  assert.equal(readPrompt(pane('pane-ask-two-first.txt'), 'claude').kind, 'question');
});

// The pane after claude's ExitPlanMode in plan mode (2.1.341): the plan between dashed rules, then `Would you like to
// proceed?` and its rows. Approve is `Yes, manually approve edits` (never the row that switches the mode); Deny is Esc.
const PLAN_PANE = pane('pane-plan-approval.txt');

// A pane that takes keys as claude does: ↑/↓ move the highlight, Enter picks it, Esc leaves the approval.
function planPane() {
  const lines = PLAN_PANE.split('\n');
  const rows = lines.map((l, i) => (/^\s*(❯\s*)?\d\.\s/.test(l) && i > lines.findIndex((x) => /Would you like to proceed\?/.test(x)) ? i : -1)).filter((i) => i !== -1);
  let at = 0;
  let picked = null;
  const draw = () => (picked !== null ? 'done\n' : lines.map((l, i) => {
    const k = rows.indexOf(i);
    return k === -1 ? l : `${k === at ? ' ❯ ' : '   '}${l.replace(/^\s*(❯\s*)?/, '')}`;
  }).join('\n'));
  return {
    pressed: [],
    get picked() { return picked; },
    capture: async () => draw(),
    async keys(...keys) {
      this.pressed.push(...keys);
      for (const k of keys) {
        if (k === 'Down') at = Math.min(rows.length - 1, at + 1);
        else if (k === 'Up') at = Math.max(0, at - 1);
        else if (k === 'Enter') picked = at;
        else if (k === 'Escape') picked = 'esc';
      }
    },
  };
}

test('claude\'s plan approval is read as one the page answers: Approve plan, or Keep planning with Esc', async () => {
  const screen = readApproval(PLAN_PANE, 'claude');
  assert.equal(screen.plan, true);
  assert.equal(screen.complete, true);
  assert.equal(screen.options[screen.approve].label, 'Yes, manually approve edits');
  assert.equal(screen.escDenies, true);
  assert.equal(readPrompt(PLAN_PANE, 'claude').kind, 'approval');
  assert.equal(hasPromptBottom(PLAN_PANE, 'claude', 'approval'), true);
  // A numbered list in the plan itself is never taken for its options.
  assert.deepEqual(screen.options.slice(0, 3).map((o) => o.n), [1, 2, 3]);

  const approving = planPane();
  const io = { capture: approving.capture, keys: (...k) => approving.keys(...k), agent: 'claude', sleep: async () => {}, waitMs: 50 };
  assert.deepEqual(await answerApproval(io, { decision: 'approve', key: screen.key }), { moves: 1, agent: 'claude' });
  assert.deepEqual(approving.pressed, ['Down', 'Enter']);
  assert.equal(approving.picked, 1, 'Yes, manually approve edits');

  const keeping = planPane();
  await answerApproval({ ...io, capture: keeping.capture, keys: (...k) => keeping.keys(...k) }, { decision: 'deny', key: screen.key });
  assert.deepEqual(keeping.pressed, ['Escape']);
});

test('a plan approval with no row that leaves edits to ask is not one the page answers', () => {
  const autoOnly = PLAN_PANE.replace('Yes, manually approve edits', 'Yes, and bypass permissions');
  assert.equal(readApproval(autoOnly, 'claude'), null);
});

// Claude Code 2.1.341's picker (shared/__fixtures__/pane-ask-341-*.txt, captured from a real claude): `Ask · <header>`
// over the question, its own row the last numbered one (`Type something else`, then the text typed into it), and a key
// hint that starts `↑/↓ to navigate`. Before this was read, every answer from the Chat tab was refused as `no-picker`
// (`the agent's terminal shows no question now`) while the question was still there.
const LONG = {
  question: "Where should we store session drafts? localStorage persists across tabs and browser restarts with zero server cost, but drafts stay on one device and can leak between users on shared machines. sessionStorage is the most private option because drafts vanish when the tab closes, yet that also means a crash or accidental close loses work. Saving to the server lets drafts follow the user across devices and survive crashes, but it adds API work, storage costs, and privacy obligations. Which approach should we use?",
  options: ['localStorage', 'sessionStorage', 'Server'],
  descriptions: ['Persists across restarts on one device; no backend work needed.', 'Clears when the tab closes; most private but easiest to lose.', 'Syncs across devices and survives crashes; needs API and storage.'],
};

// A pane that takes keys as 2.1.341's single-question picker does: ↑/↓ move, text typed on the own row replaces its
// label, Enter answers.
function picker341() {
  const lines = pane('pane-ask-341-long.txt').split('\n');
  const rowAt = lines.map((l, i) => (/^\s*(❯\s*)?\d\.\s/.test(l) ? i : -1)).filter((i) => i !== -1);
  let at = 0;
  let typed = '';
  let answered = null;
  const draw = () => (answered !== null ? '' : lines.map((l, i) => {
    const k = rowAt.indexOf(i);
    if (k === -1) return /to navigate/.test(l) && at === 3 ? l.replace('enter to select', 'enter to submit') : l;
    const label = k === 3 && typed ? `4. ${typed}` : l.replace(/^\s*(❯\s*)?/, '');
    return `${k === at ? '  ❯ ' : '    '}${label}`;
  }).join('\n'));
  return {
    pressed: [],
    get answered() { return answered; },
    capture: async () => draw(),
    async keys(...keys) {
      this.pressed.push(...keys);
      for (const k of keys) {
        if (k === 'Down') at = Math.min(3, at + 1);
        else if (k === 'Up') at = Math.max(0, at - 1);
        else if (k === 'Enter') answered = at === 3 ? typed : at;
      }
    },
    async literal(text) { if (at === 3) typed += text; },
  };
}

test('claude 2.1.341\'s picker is read: a long wrapped question, its options, and its own row before and after typing', () => {
  const screen = readQuestionPicker(pane('pane-ask-341-long.txt'));
  assert.match(screen.question, /^Where should we store session drafts\? .* Which approach should we use\?$/);
  assert.deepEqual(screen.options.map((o) => o.label), LONG.options);
  assert.deepEqual(screen.own, { n: 4, typed: false, text: '', highlighted: false, chosen: false });
  assert.deepEqual(screen.tabs, { questions: [{ name: 'Draft store', answered: false }], submit: false });
  assert.equal(matchQuestion(screen, LONG).ok, true);
  const typed = readQuestionPicker(pane('pane-ask-341-own-typed.txt'));
  assert.deepEqual(typed.own, { n: 4, typed: true, text: 'can you clarify?', highlighted: true, chosen: false });
  assert.deepEqual(typed.options.map((o) => o.label), LONG.options, 'the typed row is never taken for an option');
  assert.equal(matchQuestion(typed, { ...LONG, text: 'can you clarify?' }).ok, true);
  // The picker's key hint is no approval's.
  assert.equal(readApproval(pane('pane-ask-341-long.txt'), 'claude'), null);
  assert.equal(readPrompt(pane('pane-ask-341-long.txt'), 'claude').kind, 'question');
});

test('an answer of the person\'s own to claude 2.1.341\'s long question is typed into its own row and sent', async () => {
  const p = picker341();
  const io = { capture: p.capture, keys: (...k) => p.keys(...k), literal: (t) => p.literal(t), agent: 'claude', sleep: async () => {}, waitMs: 50 };
  await answerQuestions(io, [{ ...LONG, text: 'can you clarify?' }]);
  assert.equal(p.answered, 'can you clarify?');
  assert.deepEqual(p.pressed, ['Down', 'Down', 'Down', 'Enter']);
  const q = picker341();
  await answerQuestions({ ...io, capture: q.capture, keys: (...k) => q.keys(...k), literal: (t) => q.literal(t) }, [{ ...LONG, pick: 2 }]);
  assert.equal(q.answered, 2);
});

test('claude 2.1.341\'s two questions: tabs, a multi-select with Next, and the review it names by header', () => {
  const first = readQuestionPicker(pane('pane-ask-341-two-first.txt'));
  assert.deepEqual(first.tabs, { questions: [{ name: 'Colour', answered: false }, { name: 'Sizes', answered: false }], submit: true });
  assert.equal(first.multiSelect, false);
  const second = readQuestionPicker(pane('pane-ask-341-two-second.txt'));
  assert.equal(second.multiSelect, true);
  assert.deepEqual(second.options.map((o) => o.label), ['Small', 'Medium', 'Large']);
  assert.deepEqual(second.next, { label: 'Next', highlighted: false });
  assert.equal(readQuestionPicker(pane('pane-ask-341-two-toggled.txt')).options[0].chosen, true);
  assert.equal(readQuestionPicker(pane('pane-ask-341-multi-one.txt')).next.label, 'Submit');
  const review = readQuestionPicker(pane('pane-ask-341-two-review.txt'));
  assert.equal(review.step, 'review');
  assert.deepEqual(review.answers, [{ question: 'Colour', answer: 'Red' }, { question: 'Sizes', answer: 'Small' }]);
  const wants = [
    { question: 'Which colour?', options: ['Red', 'Green', 'Blue'], pick: 0 },
    { question: 'Which sizes?', options: ['Small', 'Medium', 'Large'], multiSelect: true, picks: [0] },
  ];
  assert.equal(matchReview(review, wants).ok, true);
  assert.equal(matchReview(review, [wants[0], { ...wants[1], picks: [1] }]).ok, false, 'another answer is not this review');
});
