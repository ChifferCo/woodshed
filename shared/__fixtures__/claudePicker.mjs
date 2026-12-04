// A stand-in for claude's AskUserQuestion picker and permission dialog, for the tests of session/panePrompt.mjs and
// statusd's POST /answer: it draws what the real one draws (copied from the captures beside it, pane-ask-*.txt and
// pane-permission-bash.txt, Claude Code 2.1.328; a multi-select question and a typed answer as 2.1.335 draws them,
// pane-ask-multi-*.txt and pane-ask-typed*.txt; with `spec.gutter`, a long question behind the `│` gutter 2.1.337 draws,
// wrapped at that many columns, pane-ask-gutter-*.txt) and takes the keys the real one takes: ↑/↓ move the highlight, Enter
// picks (or turns a multi-select's option on or off), a digit picks its row, Tab/←/→ move between questions, Esc
// cancels, and text typed on the Type something row is the answer of the person's own.
// In memory (`createPicker`), or in a tmux pane: `node claudePicker.mjs <spec.json> <answers file>`, which writes what
// was picked to the answers file as JSON once the picker closes.

import fs from 'node:fs';

const RULE = '─'.repeat(80);

/**
 * @param {{questions?: {question: string, header: string, options: string[], multiSelect?: boolean}[],
 *   approval?: {title: string, command: string}}} spec
 */
export function createPicker(spec) {
  const questions = spec.questions ?? [];
  const state = {
    tab: 0,
    at: 0,
    // A single-select question's pick, an index, or 'own' for its typed text; a multi-select's, the indexes turned on.
    picks: questions.map((q) => (q.multiSelect ? [] : null)),
    typed: questions.map(() => ''),
    done: null,
  };
  const several = questions.length > 1;
  // A question as 2.1.337 draws one longer than the pane: wrapped at a word, each line behind `│ `.
  const drawn = (text, first, rest) => {
    if (!spec.gutter || text.length <= spec.gutter) return [`${first}${text}`];
    const lines = [''];
    for (const word of text.split(' ')) {
      if (lines[lines.length - 1] && lines[lines.length - 1].length + 1 + word.length > spec.gutter) lines.push('');
      lines[lines.length - 1] += `${lines[lines.length - 1] ? ' ' : ''}${word}`;
    }
    return lines.map((l, i) => `${i ? rest : first}${l}`);
  };
  const multi = () => state.tab < questions.length && Boolean(questions[state.tab].multiSelect);
  // A multi-select question's rows go on past Type something to its Next (Submit when it is the only question).
  const rows = () => (state.done ? [] : spec.approval ? ['Yes', 'Yes, and always allow access to this folder', 'No']
    : state.tab === questions.length ? ['Submit answers', 'Cancel']
      : [...questions[state.tab].options, 'Type something.', ...(multi() ? [several ? 'Next' : 'Submit'] : []), 'Chat about this']);
  const ownAt = () => questions[state.tab].options.length;
  const answered = (k) => (questions[k].multiSelect ? state.picks[k].length > 0 || Boolean(state.typed[k]) : state.picks[k] !== null);
  const answerOf = (k) => {
    const q = questions[k];
    if (!q.multiSelect) return state.picks[k] === 'own' ? state.typed[k] : q.options[state.picks[k]];
    return [...[...state.picks[k]].sort((a, b) => a - b).map((i) => q.options[i]), ...(state.typed[k] && !state.ownOff ? [state.typed[k]] : [])].join(', ');
  };

  function render() {
    const out = ['', '❯ Earlier, the person asked something.', '', RULE];
    if (state.done) {
      out.length = 0;
      out.push(state.done.cancelled ? '● Declined to answer' : '● Answered', '', RULE, '❯ ', RULE);
      return out.join('\n');
    }
    if (spec.approval) {
      out.push(' Bash command', ' Tip: auto mode handles these prompts for you', ` ${spec.approval.what ?? 'Run it'}`, '╌'.repeat(80), ` ${spec.approval.command}`, '╌'.repeat(80), ` ${spec.approval.title}`);
      rows().forEach((r, i) => out.push(` ${i === state.at ? '❯' : ' '} ${i + 1}. ${r}`));
      out.push('', ' Esc to cancel · Tab to amend');
      return out.join('\n');
    }
    const tabs = questions.map((q, i) => `${answered(i) ? '☒' : '☐'} ${q.header}`).join('  ');
    // A multi-select question has the Submit tab and the review even when it is the only one.
    out.push(several || questions.some((q) => q.multiSelect) ? `←  ${tabs}  ✔ Submit  →` : ` ${tabs}`, '');
    if (state.tab === questions.length) {
      out.push('Review your answers', '');
      questions.forEach((q, i) => out.push(...drawn(q.question, spec.gutter ? ' │ ● ' : ' ● ', ' │   '), `   → ${answerOf(i)}`));
      out.push('');
      rows().forEach((r, i) => out.push(`${i === state.at ? '❯' : ' '} ${i + 1}. ${r}`));
      return out.join('\n');
    }
    const q = questions[state.tab];
    out.push(...drawn(q.question, spec.gutter ? '│ ' : '', '│ '), '');
    const list = rows();
    const typed = state.typed[state.tab];
    list.forEach((r, i) => {
      const cursor = i === state.at ? '❯' : ' ';
      if (i === list.length - 1) out.push(RULE);
      if (multi() && i === ownAt() + 1) {
        out.push(`${cursor}    ${r}`);
        return;
      }
      const n = multi() && i > ownAt() ? i : i + 1;
      if (multi() && i <= ownAt()) {
        const on = i === ownAt() ? Boolean(typed) && !state.ownOff : state.picks[state.tab].includes(i);
        const label = i === ownAt() ? typed || 'Type something' : r;
        out.push(`${cursor} ${n}. [${on ? '✔' : ' '}] ${label}`);
        if (i < q.options.length) out.push(`         ${r} is one of the options`);
        return;
      }
      const mark = state.picks[state.tab] === i ? ' ✔' : '';
      out.push(`${cursor} ${n}. ${i === ownAt() && typed ? typed : r}${mark}`);
      if (i < q.options.length) out.push(`     ${r} is one of the options`);
    });
    out.push('', 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel');
    return out.join('\n');
  }

  function pick(i) {
    if (spec.approval) {
      state.done = { approval: rows()[i] };
      return;
    }
    if (state.tab === questions.length) {
      state.done = i === 0 ? { answers: questions.map((q, k) => answerOf(k)) } : { cancelled: true };
      return;
    }
    const q = questions[state.tab];
    if (q.multiSelect && i < q.options.length) {
      const on = state.picks[state.tab];
      state.picks[state.tab] = on.includes(i) ? on.filter((k) => k !== i) : [...on, i];
      return;
    }
    if (q.multiSelect && i === q.options.length) {
      // Enter on the own row turns its text off and on, as claude's does.
      state.ownOff = !state.ownOff;
      return;
    }
    if (q.multiSelect && i === q.options.length + 1) {
      // Next, or Submit for the only question: on to the review.
      state.tab++;
      state.at = 0;
      return;
    }
    if (q.multiSelect || i > q.options.length || (i === q.options.length && !state.typed[state.tab])) return;
    state.picks[state.tab] = i === q.options.length ? 'own' : i;
    if (!several) {
      state.done = { answers: [answerOf(0)] };
      return;
    }
    state.tab++;
    state.at = state.tab < questions.length && Number.isInteger(state.picks[state.tab]) ? state.picks[state.tab] : 0;
  }

  /** Text typed as it is: it goes into the Type something row while that row is highlighted, and nowhere else. */
  function type(text) {
    if (state.done || spec.approval || state.tab === questions.length || state.at !== ownAt()) return;
    state.typed[state.tab] += text;
  }

  /** @param {string} key  Up, Down, Left, Right, Tab, Enter, Escape or a digit (typed as text on the own row) */
  function press(key) {
    if (state.done) return;
    if (/^[1-9]$/.test(key) && !spec.approval && state.tab < questions.length && state.at === ownAt()) {
      type(key);
      return;
    }
    const n = rows().length;
    if (key === 'Up') state.at = Math.max(0, state.at - 1);
    else if (key === 'Down') state.at = Math.min(n - 1, state.at + 1);
    else if (key === 'Enter') pick(state.at);
    else if (/^[1-9]$/.test(key) && Number(key) <= n) pick(Number(key) - 1);
    else if (key === 'Escape') state.done = { cancelled: true };
    else if ((key === 'Right' || key === 'Tab') && several && state.tab < questions.length) {
      state.tab++;
      state.at = 0;
    } else if (key === 'Left' && several && state.tab > 0) {
      state.tab--;
      state.at = Number.isInteger(state.picks[state.tab]) ? state.picks[state.tab] : 0;
    }
  }

  return { render, press, type, state };
}

const KEYS = { '\x1b[A': 'Up', '\x1b[B': 'Down', '\x1b[C': 'Right', '\x1b[D': 'Left', '\x1bOA': 'Up', '\x1bOB': 'Down', '\x1bOC': 'Right', '\x1bOD': 'Left', '\r': 'Enter', '\t': 'Tab', '\x1b': 'Escape' };

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const [specFile, answersFile] = process.argv.slice(2);
  const picker = createPicker(JSON.parse(fs.readFileSync(specFile, 'utf8')));
  const draw = () => process.stdout.write(`\x1b[2J\x1b[H${picker.render().replace(/\n/g, '\r\n')}`);
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    for (const seq of chunk.match(/\x1b\[[A-D]|\x1bO[A-D]|[\s\S]/g) ?? []) {
      if (KEYS[seq] || /^[0-9]$/.test(seq)) picker.press(KEYS[seq] ?? seq);
      else picker.type(seq);
      if (picker.state.done) fs.writeFileSync(answersFile, JSON.stringify(picker.state.done));
    }
    draw();
  });
  draw();
}
