import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createPageLayout, readShow } from './pageLayout.mjs';

// A made-up console: the person's open pages (by login), each answering a `layout` event as `answers` says.
function setup({ pages = { joel: ['shows'] }, off = new Set(), open = { bbbb2222: ['joel'], cccc3333: ['joel', 'mia'] }, ackMs = 50 } = {}) {
  const sent = [];
  let layout = null;
  const send = async (login, event, data) => {
    const mine = pages[login] ?? [];
    sent.push({ login, event, data, pages: mine.length });
    // Each page answers as a page would, after a moment: whether it opened it, or nothing at all (a page gone quiet).
    for (const page of mine) {
      if (page === 'silent') continue;
      setTimeout(() => layout.ack(login, { request: data.request, shown: page === 'shows' }), 5);
    }
    return mine.length;
  };
  layout = createPageLayout({
    send, ackMs, arrangeOn: (login) => !off.has(login),
    find: (id, login) => (open[id]?.includes(login) ? { id } : null),
  });
  return { layout, sent };
}

const caller = { id: 'aaaa1111' };

test('what a show asks is read strictly: a session id, where, and a tab', () => {
  assert.deepEqual(readShow({ id: 'bbbb2222' }), { id: 'bbbb2222', where: 'beside', tab: null }, 'beside by default');
  assert.deepEqual(readShow({ id: 'bbbb2222', where: 'below', tab: 'review' }), { id: 'bbbb2222', where: 'below', tab: 'review' });
  assert.match(readShow({ id: '../etc' }).error, /eight letters/);
  assert.match(readShow({ id: 'bbbb2222', where: 'over' }).error, /beside, below, replace/);
  assert.match(readShow({ id: 'bbbb2222', tab: 'app' }).error, /chat, tui, terminal, review/);
  assert.match(readShow(null).error, /eight letters/);
});

test('a show goes to the person\'s own pages as a layout event, and says how many opened it', async () => {
  const { layout, sent } = setup({ pages: { joel: ['shows', 'not-there'], mia: ['shows'] } });
  const answer = await layout.show({ login: 'joel', caller, body: { id: 'bbbb2222', tab: 'review' }, by: 'test' });
  assert.deepEqual(answer, { status: 200, body: { shown: 1, pages: 2 } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].login, 'joel', 'never another person\'s');
  assert.equal(sent[0].event, 'layout');
  const { request, ...rest } = sent[0].data;
  assert.match(request, /^[0-9a-f]{16}$/);
  assert.deepEqual(rest, { caller: 'aaaa1111', open: 'bbbb2222', where: 'beside', tab: 'review' });
  assert.equal(layout.waiting(), 0, 'nothing kept once answered');
});

test('the command line has no caller: the page uses its focused tile', async () => {
  const { layout, sent } = setup();
  const answer = await layout.show({ login: 'joel', caller: null, body: { id: 'bbbb2222', where: 'replace' }, by: 'command line' });
  assert.deepEqual(answer.body, { shown: 1, pages: 1 });
  assert.equal(sent[0].data.caller, null);
});

test('no page open, or none that answers in time: not shown', async () => {
  const none = setup({ pages: {} });
  assert.deepEqual((await none.layout.show({ login: 'joel', caller, body: { id: 'bbbb2222' } })).body, { shown: 0, pages: 0 });
  const quiet = setup({ pages: { joel: ['silent'] }, ackMs: 20 });
  assert.deepEqual((await quiet.layout.show({ login: 'joel', caller, body: { id: 'bbbb2222' } })).body, { shown: 0, pages: 1 });
  assert.equal(quiet.layout.waiting(), 0);
});

test('turned off, it opens nothing and says so; a session the person cannot open, or the caller itself, is refused', async () => {
  const off = setup({ off: new Set(['joel']) });
  const answer = await off.layout.show({ login: 'joel', caller, body: { id: 'bbbb2222' } });
  assert.equal(answer.status, 409);
  assert.equal(answer.body.off, true);
  assert.match(answer.body.error, /Let my sessions arrange my page/);
  assert.equal(off.sent.length, 0, 'nothing pushed');

  const { layout, sent } = setup();
  const theirs = await layout.show({ login: 'mia', caller, body: { id: 'bbbb2222' } });
  assert.deepEqual([theirs.status, theirs.body.error], [404, 'no session bbbb2222 that @mia can open']);
  const itself = await layout.show({ login: 'joel', caller: { id: 'bbbb2222' }, body: { id: 'bbbb2222' } });
  assert.equal(itself.status, 400);
  assert.equal((await layout.show({ login: 'joel', caller, body: { id: 'bbbb2222', where: 'over' } })).status, 400);
  assert.equal((await layout.show({ login: null, caller: null, body: { id: 'bbbb2222' } })).status, 409, 'no person to arrange for');
  assert.equal(sent.length, 0);
});

test('a page\'s answer counts only for the person the event went to, and only while its show waits', async () => {
  const sent = [];
  const layout = createPageLayout({
    send: async (login, event, data) => { sent.push(data); return 1; }, ackMs: 30,
    arrangeOn: () => true, find: (id) => ({ id }),
  });
  const waiting = layout.show({ login: 'joel', caller, body: { id: 'bbbb2222' } });
  await new Promise((r) => setTimeout(r, 1));
  const { request } = sent[0];
  assert.deepEqual(layout.ack('mia', { request, shown: true }).body, { counted: false }, 'another person\'s page');
  assert.deepEqual(layout.ack('joel', { request: 'nope', shown: true }).body, { counted: false });
  assert.deepEqual((await waiting).body, { shown: 0, pages: 1 });
  assert.deepEqual(layout.ack('joel', { request, shown: true }).body, { counted: false }, 'its wait is over');
});
