// Dev console only: mock designs for the activity lines among the messages of Home's orchestrator chat (home.js's
// marks). The console loads this file only when WOODSHED_DEV_FEED_MOCK=1, which console/bin/devConsole.mjs sets, and
// it does anything only with `?feed=1` to `?feed=6` on /home. It replaces the page's real marks with one made-up burst
// (6 of @local's dev sessions, 17 events over 10 minutes after the last message, and one earlier lone event), drawn in
// the design the number picks:
//   1 folded burst · 2 only what matters · 3 one line per session · 4 tidy log · 5 feed outside the chat (Activity tab)
//   6 1 + 2 + 4: routine runs fold, what needs the person or concerns a pull request is its own line, in columns
// A session's name opens it in Home's panel, as a row does. Nothing here is a final design: see the draft PR.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const feed = Number(new URLSearchParams(window.location.search).get('feed'));
  if (!(feed >= 1 && feed <= 6)) return;

  const REPO = 'https://github.com/example-org/example-repo/pull/';
  // @local's dev sessions, so a name opens a real one in the panel.
  const S = {
    a: { id: 'c1a0de0a', title: 'Retry webhook deliveries on a 429' },
    b: { id: 'c1a0de0f', title: 'Keep the time zone on recurring invoices' },
    c: { id: '5747ed02', title: 'Move invoice totals to the server' },
    d: { id: '5747ed04', title: 'Refund flow audit' },
    e: { id: '5747ed05', title: 'Cover the invoice totals with tests' },
    f: { id: '5747ed06', title: 'Write the billing page copy' },
  };
  const pr = (n, fields) => ({ url: `${REPO}${n}`, pr: { number: n, title: '', ...fields } });
  const PR_B = pr(26702, { state: 'open', checks: { total: 9, fail: 1, pending: 0 } });
  const PR_C_OPEN = pr(26712, { state: 'open', checks: { total: 9, fail: 0, pending: 9 } });
  const PR_C_READY = pr(26712, { state: 'open', review: 'approved', checks: { total: 9, fail: 0, pending: 0 } });

  // kind: routine (started, working, done with its turn), or what is worth a glance. `dot`: the rail's status classes.
  const R = (who, text, dot) => ({ who, text, dot, kind: 'routine' });
  // `short`: what the line says beside the chip, which names the pull request already.
  const K = (who, text, dot, tone, chip, short = text) => ({ who, text, dot, tone, chip, short, kind: 'key' });
  const BURST = [
    [39, R('f', 'started', 'starting')],
    [39, R('e', 'working again', 'working')],
    [40, R('f', 'started working', 'working')],
    [40, R('a', 'working again', 'working')],
    [41, R('e', 'done with its turn', 'done')],
    [41, K('c', 'pushed to its branch', 'working', null, null)],
    [42, K('c', 'opened #26712', 'working', null, PR_C_OPEN, 'opened')],
    [42, R('d', 'working again', 'working')],
    [42, R('f', 'done with its turn', 'done')],
    [43, K('a', 'asks you something', 'needs-you', 'wait', null)],
    [44, K('b', '#26702: 1 of 9 checks failed', 'failed', 'bad', PR_B, '1 of 9 checks failed')],
    [45, R('f', 'working again', 'working')],
    [46, K('d', 'stopped', 'stopped', null, null)],
    [46, R('e', 'done with its turn', 'done')],
    [47, R('e', 'working again', 'working')],
    [48, R('f', 'done with its turn', 'done')],
    [49, K('c', '#26712 approved, 9 checks passed: ready to merge', 'done', 'done', PR_C_READY, 'ready to merge')],
  ];
  const now = Date.now();
  // Placed after the conversation's last message (`at` is when the chat puts it), shown at 11:39 to 11:49.
  const events = BURST.map(([min, e], i) => ({ ...e, at: now - (BURST.length - i) * 1000, clock: `11:${String(min).padStart(2, '0')}`, key: `fm${i}` }));
  // A lone event before the first message: a run of one, which stays a plain line in every design.
  const lone = { ...R('e', 'done with its turn', 'done'), at: 1, clock: '10:58', key: 'fmlone' };
  const all = [lone, ...events];

  let open = () => {};
  const who = (e) => h('a', {
    class: 'home-mark-who', href: `/home?session=${S[e.who].id}`,
    onclick: (ev) => {
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button) return;
      ev.preventDefault();
      open(S[e.who].id);
    },
  }, S[e.who].title);
  const what = (e, short = false) => h('span', { class: `home-mark-what${e.tone ? ` is-${e.tone}` : ''}` }, short && e.chip ? e.short : e.text);
  const dot = (e) => h('span', { class: `fm-dot is-${e.dot}` }, h('span', { class: 'dot' }));
  const chip = (e) => e.chip && W.prChip({ prUrl: e.chip.url, pr: e.chip.pr }, { asLink: true, bare: true });

  // Today's line: centred, `11:40 · Name what happened`.
  const today = (e) => h('p', { class: 'home-mark' }, h('time', { class: 'home-mark-at' }, e.clock), ' · ', who(e), ' ', what(e));
  // Option 4's row: time, dot, name, what happened, chip, in columns.
  const logRow = (e) => h('div', { class: `fm-row${e.kind === 'key' ? ' is-key' : ''}` },
    h('time', { class: 'fm-at' }, e.clock), dot(e), h('span', { class: 'fm-who' }, who(e)),
    h('span', { class: 'fm-what' }, chip(e), what(e, true)));
  const range = (run) => (run[0].clock === run.at(-1).clock ? run[0].clock : `${run[0].clock}–${run.at(-1).clock}`);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const sessionsOf = (run) => [...new Set(run.map((e) => e.who))];

  // Option 1, and option 6's routine runs: one line that opens in place.
  function folded(run, { rows = logRow, quiet = false } = {}) {
    const summary = h('summary', { class: 'fm-fold-head' },
      h('time', { class: 'fm-at' }, range(run)), h('span', { class: 'fm-caret', 'aria-hidden': 'true' }, '▸'),
      h('span', null, quiet
        ? `${plural(sessionsOf(run).length, 'session')} working · ${plural(run.length, 'routine update')}`
        : `${plural(sessionsOf(run).length, 'session')} · ${plural(run.length, 'update')}`));
    return h('details', { class: 'fm-fold' }, summary, h('div', { class: 'fm-log' }, run.map(rows)));
  }

  // Option 3: a session's consecutive events merged, `working → done ×3`.
  function perSession(run) {
    // Each session once: its events in order, wherever they fell in the run.
    const bySession = new Map();
    for (const e of run) {
      if (!bySession.has(e.who)) bySession.set(e.who, []);
      bySession.get(e.who).push(e);
    }
    return [...bySession.entries()].map(([key, evs]) => {
      const words = { 'started': 'started', 'started working': 'working', 'working again': 'working', 'done with its turn': 'done' };
      const routine = evs.filter((e) => e.kind === 'routine').map((e) => words[e.text] ?? e.text);
      // `working → done` repeated: counted, not spelt out.
      const cycles = routine.filter((w) => w === 'done').length;
      const flow = [];
      if (routine[0] === 'started') flow.push('started');
      if (cycles) flow.push(`working → done${cycles > 1 ? ` ×${cycles}` : ''}`);
      else if (routine.includes('working')) flow.push('working');
      const keys = evs.filter((e) => e.kind === 'key');
      const last = evs.at(-1);
      return h('div', { class: 'fm-row is-session' },
        h('time', { class: 'fm-at' }, range(evs)), dot(last), h('span', { class: 'fm-who' }, who(last)),
        h('span', { class: 'fm-what' },
          flow.length ? h('span', { class: 'home-mark-what' }, flow.join(' · ')) : null,
          keys.map((e) => [flow.length || e !== keys[0] ? ' · ' : null, chip(e), e.chip ? ' ' : null, what(e, true)])));
    });
  }

  // What the chat draws for a run of marks between two messages, by option.
  function runSpecs(marks) {
    const run = marks.map((m) => m.event);
    const sig = `fm${feed}:${marks.map((m) => m.key).join(',')}`;
    if (run.length === 1 && feed !== 5) {
      const e = run[0];
      if (feed === 4 || feed === 6) return [{ sig, build: () => h('div', { class: 'fm-log' }, logRow(e)) }];
      if (feed === 2 && e.kind === 'routine') return [];
      if (feed === 2) return [{ sig, build: () => h('div', { class: 'fm-log' }, logRow(e)) }];
      return [{ sig, build: () => today(e) }];
    }
    if (feed === 1) return [{ sig, build: () => folded(run, { rows: (e) => logRow(e) }) }];
    if (feed === 2) {
      const keys = run.filter((e) => e.kind === 'key');
      return keys.length ? [{ sig, build: () => h('div', { class: 'fm-log' }, keys.map(logRow)) }] : [];
    }
    if (feed === 3) return [{ sig, build: () => h('div', { class: 'fm-log' }, perSession(run)) }];
    if (feed === 4) return [{ sig, build: () => h('div', { class: 'fm-log' }, run.map(logRow)) }];
    if (feed === 5) return [];
    // 6: routine stretches fold, key events stand on their own.
    return [{
      sig,
      build: () => {
        const parts = [];
        let routine = [];
        const flush = () => {
          if (routine.length === 1) parts.push(logRow(routine[0]));
          else if (routine.length) parts.push(folded(routine, { quiet: true }));
          routine = [];
        };
        for (const e of run) {
          if (e.kind === 'routine') routine.push(e);
          else {
            flush();
            parts.push(logRow(e));
          }
        }
        flush();
        return h('div', { class: 'fm-log' }, parts);
      },
    }];
  }

  // Option 5: an Activity tab beside the Inbox, roughly: the panel's title becomes two tabs.
  function panel({ title, panelEl, body }) {
    if (feed !== 5) return;
    const list = h('div', { class: 'fm-activity', hidden: true },
      h('p', { class: 'fm-activity-note' }, 'What moved among your sessions while this page was open.'),
      h('div', { class: 'fm-log' }, [...all].reverse().map(logRow)));
    body.append(list);
    const tab = (label, on) => {
      const button = h('button', {
        type: 'button', class: `fm-tab${on ? ' is-on' : ''}`,
        onclick: () => {
          const activity = label === 'Activity';
          panelEl.classList.toggle('fm-is-activity', activity);
          list.hidden = !activity;
          for (const b of title.querySelectorAll('.fm-tab')) b.classList.toggle('is-on', b === button);
        },
      }, label);
      return button;
    };
    const count = title.querySelector('.home-inbox-count');
    title.replaceChildren(tab('Inbox', true), count, tab('Activity', false), h('span', { class: 'fm-tab-count' }, String(all.length)));
    if (new URLSearchParams(window.location.search).get('tab') === 'activity') title.querySelectorAll('.fm-tab')[1].click();
  }

  document.head.append(h('style', null, `
.fm-log { display: grid; grid-template-columns: max-content 8px minmax(0, max-content) minmax(0, 1fr); column-gap: 10px; row-gap: 3px; align-items: baseline; font: 400 11.5px/1.5 var(--mono); color: var(--meta); }
.fm-row { display: contents; }
.fm-at { color: var(--meta); font: 400 11.5px/1.5 var(--mono); white-space: nowrap; }
.fm-dot { display: inline-flex; align-items: center; height: 1em; transform: translateY(1px); }
.fm-who { min-width: 0; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fm-who .home-mark-who { color: var(--sub); font-family: "Red Hat Display", system-ui, sans-serif; font-weight: 600; text-decoration: none; }
.fm-who .home-mark-who:hover { text-decoration: underline; }
.fm-what { min-width: 0; display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; }
.fm-row.is-session .fm-what { display: block; }
.fm-log:has(.is-session) { row-gap: 6px; }
.fm-row:not(.is-key):not(.is-session) .home-mark-what { opacity: 0.85; }
.fm-row.is-key .fm-who .home-mark-who { color: var(--ink); }
.fm-what .prchip { font-size: 11px; }
.fm-fold { grid-column: 1 / -1; font: 400 11.5px/1.5 var(--mono); color: var(--meta); }
.fm-fold > .fm-log { margin: 4px 0 2px 0; padding-left: 0; }
.fm-fold-head { list-style: none; cursor: pointer; display: inline-flex; gap: 10px; align-items: baseline; }
.fm-fold-head::-webkit-details-marker { display: none; }
.fm-fold-head:hover span:last-child { color: var(--sub); text-decoration: underline; }
.fm-caret { display: inline-block; width: 8px; transition: none; }
.fm-fold[open] .fm-caret { transform: rotate(90deg); }
.fm-log > .fm-fold { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; }
.fm-log > .fm-fold > .fm-fold-head { grid-column: 1 / -1; }
.fm-log > .fm-fold > .fm-log { grid-column: 1 / -1; grid-template-columns: subgrid; margin: 2px 0; }
.home-panel.fm-is-activity .home-summary, .home-panel.fm-is-activity .home-sess { display: none; }
.fm-activity { padding: 12px 16px; }
.fm-activity[hidden] { display: none; }
.fm-activity-note { margin: 0 0 10px; font: 400 12.5px/1.5 "Red Hat Display", system-ui, sans-serif; color: var(--meta); }
.fm-activity .fm-log { grid-template-columns: max-content 8px minmax(0, 1fr); }
.fm-activity .fm-what { grid-column: 3; margin-bottom: 6px; }
.fm-tab { background: none; border: 0; padding: 2px 0; margin-right: 2px; font: 600 15px/1.3 "Red Hat Display", system-ui, sans-serif; color: var(--meta); cursor: pointer; border-bottom: 2px solid transparent; }
.fm-tab.is-on { color: var(--ink); border-bottom-color: var(--ink); }
.fm-tab-count { font: 400 12px/1 var(--mono); color: var(--meta); }
@media (max-width: 720px) {
  .fm-log { grid-template-columns: max-content 8px minmax(0, 1fr); }
  .fm-row > .fm-what { grid-column: 3; margin-bottom: 4px; }
  .fm-who { max-width: none; }
}
`));

  window.WoodshedFeedMock = {
    feed,
    // home.js hands over how a session opens in its panel.
    connect(api) {
      open = api.open;
    },
    // In the chat's place of the page's real marks: none at all for option 5, whose events are in the panel.
    marks: () => (feed === 5 ? [] : all.map((e) => ({ at: e.at, key: e.key, event: e, build: () => today(e) }))),
    runSpecs,
    panel,
  };
})();
