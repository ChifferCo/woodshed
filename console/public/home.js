// Home's pane (/home), beside the rail: what needs the person, at a glance, kept current as the list changes. A summary
// grouped as Needs you, Needs a fix, Ready to merge and In progress (home.cjs, summarize), and on the right the Live
// column: one line per change, newest first (home.cjs, changes), written down here as the lists come in, so it holds
// what happened while the page was open, wherever in the console it was. Nothing here calls a model, and nothing acts
// on a session but Open and, on a stopped one that can start again, Resume: the rail's own button, handed in by
// session.js (`resume`), so it does on Home what it does on the rail.
//
// The main column keeps a place under the summary (`home-talk`, empty and hidden) for a conversation Home may hold
// later: it draws nothing now.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const Home = window.WoodshedHome;
  // The most lines the Live column keeps: it is what happened while the page was open, not a history.
  const MAX_LINES = 200;
  // A line this new is tinted, so what just happened stands out from the rest.
  const FRESH_MS = 60_000;
  // How long a row that changed group says where it came from.
  const MOVED_MS = 2 * 60_000;
  // The tint and the marks are redrawn this often while Home shows, so they go when their time is up.
  const TICK_MS = 10_000;

  const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  // A group's name in a moved row's mark: In progress's without its `· nothing for you yet`.
  const groupName = (key) => Home.TITLES[key].split(' ·')[0];

  /**
   * @param {{resume?: (s: object, opts: {small: boolean}) => Element|null}} [opts]  `resume`: the Resume button for a
   *   session that can start again, or null; Home shows none without it. `small` for a compact In progress row
   */
  function createHome({ resume = () => null } = {}) {
    const lines = [];
    let groups = null;
    const moved = new Map();
    let last = null;
    let timer = 0;
    // Each Live line's element, kept once drawn: a new line is put in above them, never the list drawn again, so a
    // screen reader reads out only the new line, not the whole column at every tick.
    const drawn = new Map();
    // What the summary showed last: it is drawn again only when that changes, so the keyboard's place on an Open or a
    // name is not lost at every tick and every list.
    let shownKey = null;
    // Whether the groups compared with came from the list kept from the last visit.
    let baseKept = false;

    const live = h('ol', { class: 'home-lines', 'aria-live': 'polite' });
    const quiet = h('p', { class: 'home-quiet' }, 'Nothing has changed since this page opened. A line shows here each time one of your sessions moves.');
    const summary = h('div', { class: 'home-summary' });
    const count = h('span', { class: 'home-count' });
    // The place a conversation will go: empty and hidden until Home has one.
    const talk = h('div', { class: 'home-talk', hidden: true });
    const el = h('div', { class: 'home-page', hidden: true },
      h('section', { class: 'home-main', 'aria-labelledby': 'home-title' },
        h('a', { class: 'home-back', href: '/' }, '‹ Sessions'),
        h('div', { class: 'home-head' }, h('h1', { class: 'title', id: 'home-title' }, 'Home'), count),
        summary,
        talk),
      h('aside', { class: 'home-live', 'aria-label': 'Live' },
        h('h2', { class: 'home-live-head' }, 'Live'),
        quiet,
        live));

    /**
     * Writes down what moved between the list the page had and the one it has now. Called on every new list, whether
     * Home shows or not, so the Live column has what happened while another page was open.
     */
    function note(before, after, opts) {
      const at = Date.now();
      const found = Home.changes(before, after, { W, ...opts });
      // Newest first, and the lines of one list in the order they were found.
      lines.unshift(...found.map((line) => ({ ...line, at })));
      lines.splice(MAX_LINES);
      if (found.length && !el.hidden) drawLines();
    }

    function chips(row) {
      return row.prs.map(({ url, pr, runs }) => W.prChip({ prUrl: url, pr, runs, branch: row.s.branch, repo: row.s.repo }, { asLink: true }));
    }

    function movedMark(id) {
      const mark = moved.get(id);
      if (!mark || Date.now() - mark.at >= MOVED_MS) return null;
      return h('span', { class: 'home-moved' }, `moved from ${groupName(mark.from)} · ${clock(mark.at)}`);
    }

    function rowOf(row, key) {
      const mark = movedMark(row.s.id);
      const href = `/s/${row.s.id}`;
      const cls = `home-row${key === 'progress' ? ' is-compact' : ''}${mark ? ' is-moved' : ''}`;
      if (key === 'progress') {
        return h('li', { class: cls, 'data-session': row.s.id },
          chips(row),
          h('a', { class: 'home-row-title', href }, row.s.title),
          h('span', { class: 'home-row-text' }, row.text),
          mark,
          resume(row.s, { small: true }));
      }
      return h('li', { class: cls, 'data-session': row.s.id },
        h('div', { class: 'home-row-body' },
          h('div', { class: 'home-row-top' }, chips(row), h('a', { class: 'home-row-title', href }, row.s.title)),
          h('p', { class: 'home-row-text', title: row.text }, row.text),
          mark),
        h('div', { class: 'home-actions' },
          resume(row.s, { small: false }),
          h('a', { class: 'btn btn-plain home-open', href, 'aria-label': `Open ${row.s.title}` }, 'Open')));
    }

    // Everything the summary shows, as one string, to tell whether it changed since it was drawn.
    function summaryKey(sum) {
      const now = Date.now();
      return JSON.stringify([sum.total, sum.counts, sum.sections.map((section) => [section.key, section.rows.map((row) => [
        row.s.id, row.s.title, row.text, row.s.status, row.prs.map(({ url, pr, runs }) => [url, pr, runs]),
        moved.has(row.s.id) && now - moved.get(row.s.id).at < MOVED_MS ? moved.get(row.s.id) : null])])]);
    }

    function drawSummary(sum) {
      const key = summaryKey(sum);
      if (key === shownKey) return;
      shownKey = key;
      const badge = Home.badge(sum);
      count.className = `home-count${badge ? ` is-${badge.tone}` : ''}`;
      count.textContent = badge?.text ?? '';
      if (!sum.total) {
        summary.replaceChildren(h('div', { class: 'home-first' },
          h('p', { class: 'home-first-lead' }, 'Home keeps track of your sessions, so you don’t have to open each one.'),
          h('ol', { class: 'home-first-steps' },
            h('li', null, h('b', null, 'What needs you comes first.'), ' A session asking you something, a pull request ready to merge, a check that fails.'),
            h('li', null, h('b', null, 'The rest waits below.'), ' Drafts and sessions at work, a line each.'),
            h('li', null, h('b', null, 'Live says what just moved.'), ' A line for each change, newest first, without opening a session.')),
          h('p', { class: 'home-first-start' }, h('a', { class: 'btn btn-plain', href: '/?new=1' }, 'New session'), ' Your first session shows here once it starts.')));
        return;
      }
      const parts = [];
      if (!sum.counts.needs && !sum.counts.fix && !sum.counts.ready) {
        const working = sum.counts.progress;
        parts.push(h('div', { class: 'home-clear' },
          h('p', { class: 'home-clear-head' }, h('span', { class: 'home-ok', 'aria-hidden': 'true' }, '✓'), ' Nothing needs you'),
          h('p', { class: 'home-clear-sub' }, `${working ? `${working === 1 ? 'One session is' : `${working} sessions are`} at work.` : 'None of your sessions is at work.'} This page changes as soon as one needs you.`)));
      }
      if (sum.sections.length) {
        parts.push(h('div', { class: 'home-card' }, sum.sections.map((section) => h('section', { class: `home-group is-${section.key}` },
          h('h2', { class: 'home-group-head' }, h('span', null, section.title), h('span', { class: 'count' }, section.rows.length)),
          h('ol', { class: 'home-rows' }, section.rows.map((row) => rowOf(row, section.key)))))));
      }
      // The keyboard's place, an Open or a name, is put back on the same session's, where it still is.
      const focused = typeof document !== 'undefined' && summary.contains?.(document.activeElement) ? document.activeElement : null;
      const place = focused && { id: focused.closest?.('[data-session]')?.dataset.session, cls: focused.className };
      summary.replaceChildren(...parts);
      if (place?.id) summary.querySelector(`[data-session="${place.id}"] [class="${place.cls}"]`)?.focus();
    }

    function lineOf(line) {
      return h('li', { class: 'home-line' },
        h('time', { class: 'home-line-at', datetime: new Date(line.at).toISOString() }, clock(line.at)),
        h('span', { class: 'home-line-body' },
          h('a', { class: 'home-line-who', href: `/s/${line.id}` }, line.title), ' ',
          h('span', { class: `home-line-what${line.tone ? ` is-${line.tone}` : ''}` }, line.text)));
    }

    function drawLines() {
      const now = Date.now();
      quiet.hidden = lines.length > 0;
      const kept = new Set(lines);
      for (const [line, li] of drawn) {
        if (kept.has(line)) continue;
        li.remove();
        drawn.delete(line);
      }
      // The lines not drawn yet are the newest, at the top: put in above the rest, in their order.
      const fresh = lines.filter((line) => !drawn.has(line));
      for (const line of [...fresh].reverse()) {
        const li = lineOf(line);
        drawn.set(line, li);
        live.prepend(li);
      }
      for (const [line, li] of drawn) li.classList.toggle('is-fresh', now - line.at < FRESH_MS);
    }

    /**
     * Takes the list the page has now, and draws it while Home shows. Called on every list, shown or not: it keeps each
     * row's group between lists, so a row that moved group while another page was open is marked too.
     * @param {{data: object, summary?: object, kept?: boolean}} args  `summary`: home.cjs's for this list, when the page
     *   has it already; `kept`: the list is the one kept from the last visit (session.js readLast), so what changed
     *   between it and the next is no move to mark, as the Live column says nothing of it either
     */
    function update({ data, summary = null, kept = false }) {
      const sum = summary ?? Home.summarize(data.sessions, { W, login: data.login, onePerson: data.onePerson === true });
      const sameList = data === last;
      last = data;
      const { now, moved: found } = Home.moves(baseKept && !sameList ? null : groups, sum);
      if (!sameList) baseKept = kept;
      groups = now;
      for (const move of found) moved.set(move.id, { from: move.from, at: Date.now() });
      // A mark whose time is up, or whose session left Home, is forgotten.
      for (const [id, mark] of moved) if (!now.has(id) || Date.now() - mark.at >= MOVED_MS) moved.delete(id);
      if (el.hidden) return;
      drawSummary(sum);
      drawLines();
    }

    function show(on) {
      if (el.hidden === !on) return;
      el.hidden = !on;
      clearInterval(timer);
      timer = on ? setInterval(() => { if (last) update({ data: last }); }, TICK_MS) : 0;
      if (on && last) update({ data: last });
    }

    return { el, note, update, show };
  }

  W.createHome = createHome;
})();
