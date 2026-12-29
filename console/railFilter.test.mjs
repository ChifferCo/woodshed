// The rail head's one Filter (common.js, railFilter and peoplePicker; session.js, railHead): its Project and People
// sections, what the pill says, and the choices it keeps. Read from common.js the way a page loads it, on a small
// stand-in for the DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { railFilterText } = require('./public/projectColors.cjs');
// An array made in the page's context, as one of the test's own.
const plain = (v) => JSON.parse(JSON.stringify(v));

class Node {}
class Text extends Node {
  constructor(text) {
    super();
    this.text = text;
  }
  get textContent() { return this.text; }
}
class Element extends Node {
  constructor(doc, tag) {
    super();
    this.doc = doc;
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.hidden = false;
    this.open = false;
    const el = this;
    this.classList = {
      toggle(c, on) {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        if (on ?? !set.has(c)) set.add(c);
        else set.delete(c);
        el.className = [...set].join(' ');
      },
      contains: (c) => el.className.split(/\s+/).includes(c),
    };
    this.className = '';
    this.title = '';
  }
  get dataset() {
    return Object.fromEntries(Object.entries(this.attrs).filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v]));
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  dispatch(type, extra = {}) {
    const e = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (let n = this; n; n = n.parent) for (const fn of n.listeners[type] ?? []) fn(e);
    return e;
  }
  click() { this.dispatch('click'); }
  focus() { this.doc.activeElement = this; }
  append(...c) {
    for (const x of c) x.parent = this;
    this.children.push(...c);
  }
  replaceChildren(...c) {
    this.children = [];
    this.append(...c);
  }
  set textContent(t) { this.replaceChildren(new Text(String(t))); }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  contains(n) {
    for (; n; n = n.parent) if (n === this) return true;
    return false;
  }
  // Laid out unless it or a parent is hidden, or it is inside a closed <details> past its summary, as offsetParent
  // says in a browser.
  get offsetParent() {
    for (let n = this; n; n = n.parent) {
      if (n.hidden) return null;
      if (n.parent?.tag === 'details' && !n.parent.open && n.tag !== 'summary') return null;
    }
    return this.doc.body;
  }
  all() { return this.children.flatMap((c) => (c instanceof Element ? [c, ...c.all()] : [])); }
  querySelectorAll(sel) {
    const cls = /^\.([\w-]+)$/.exec(sel);
    const data = /^\[data-([\w-]+)="(.*)"\]$/.exec(sel);
    return this.all().filter((n) => (cls ? n.classList.contains(cls[1]) : data ? n.getAttribute(`data-${data[1]}`) === data[2] : false));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

function page() {
  const listeners = {};
  const document = {
    activeElement: null,
    createElement: (tag) => new Element(document, tag),
    createTextNode: (t) => new Text(t),
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    querySelector: () => null,
    clickOn(target) { for (const fn of listeners.click ?? []) fn({ target }); },
  };
  document.body = new Element(document, 'body');
  const window = {
    WoodshedLogins: require('./public/logins.cjs'), WoodshedSessionStatus: require('./public/sessionStatus.cjs'), WoodshedAgents: require('../shared/agents.cjs'), WoodshedSetup: require('./public/setupSteps.cjs'),
    WoodshedProjectColors: require('./public/projectColors.cjs'),
  };
  const context = vm.createContext({
    window, document, Node, console, URLSearchParams, CSS: { escape: (s) => s }, fetch: () => new Promise(() => {}), matchMedia: () => ({}),
  });
  vm.runInContext(fs.readFileSync(new URL('./public/common.js', import.meta.url), 'utf8'), context);
  return { W: window.Woodshed, document };
}

const PROJECTS = [{ name: 'woodshed', color: 'teal', default: true }, { name: 'docs', color: 'plum', default: false }];
const LISTED = [{ project: 'woodshed' }, { project: 'woodshed' }, { project: 'docs' }];

// A Filter with its People section, as railHead makes it; `changes` gets each pick.
function filter() {
  const { W, document } = page();
  const changes = { people: [], project: [] };
  const people = W.peoplePicker((next) => changes.people.push(next));
  const f = W.railFilter(people, { onProject: (name) => changes.project.push(name) });
  document.body.append(f.el);
  const section = (label) => f.el.querySelectorAll('.filter-section').find((s) => s.children[0].textContent === label);
  const rows = (label) => section(label).querySelectorAll('.filter-row').map((r) => ({
    text: r.textContent, pressed: r.getAttribute('aria-pressed') === 'true', row: r,
  }));
  return { W, document, people, f, changes, section, rows };
}

test('the pill says Filter until a filter is on, then names it, and the line under the head says what is hidden', () => {
  assert.deepEqual(railFilterText({ project: null, people: [] }), { on: false, label: 'Filter', title: 'Filter the rail', note: null, clear: null });
  assert.deepEqual(railFilterText({ project: 'woodshed', people: [] }),
    { on: true, label: 'woodshed', title: 'Filter: woodshed', note: 'Showing woodshed only', clear: 'Show all projects' });
  assert.deepEqual(railFilterText({ project: null, people: ['Mona'] }),
    { on: true, label: 'Mona', title: 'Filter: Mona', note: 'Showing Mona\'s sessions only', clear: 'Show everyone\'s' });
  assert.deepEqual(railFilterText({ project: 'woodshed', people: ['Mona', '@octocat'] }),
    { on: true, label: 'woodshed · 2 people', title: 'Filter: woodshed · 2 people', note: 'Showing 2 people\'s sessions on woodshed only', clear: 'Show all' });
});

test('the menu has a Project section, each project with its colour and count, and the pick marked', () => {
  const { f, rows, section } = filter();
  const text = f.update({ projects: PROJECTS, current: 'docs', listed: LISTED, withPeople: false });
  assert.equal(f.el.hidden, false);
  assert.equal(section('Project').hidden, false);
  assert.equal(section('People').hidden, true, 'People is Everyone\'s alone');
  assert.deepEqual(rows('Project').map(({ text: t, pressed }) => [t, pressed]), [['All projects3', false], ['woodshed2', false], ['✓docs1', true]]);
  assert.equal(rows('Project')[1].row.querySelector('.proj-swatch').className, 'proj-swatch proj-teal', 'the legend of the cards\' edges');
  assert.equal(text.on, true);
  assert.equal(f.summary.textContent, 'docs▾');
  assert.equal(f.summary.className, 'filter-sum is-on', 'slate on slate-tint');
  assert.ok(f.el.classList.contains('is-on'), 'a filtered pill may give way to the rest of the row');
  assert.equal(f.summary.title, 'Filter: docs', 'the whole name, where the pill cuts it');
});

test('picking a project closes the menu, puts the focus back on the button and hands the pick on', () => {
  const { f, rows, changes, document } = filter();
  f.update({ projects: PROJECTS, current: null, listed: LISTED, withPeople: false });
  assert.equal(f.summary.textContent, 'Filter▾');
  assert.equal(f.summary.className, 'filter-sum');
  assert.deepEqual(rows('Project').filter((r) => r.pressed).map((r) => r.text), ['✓All projects3'], 'none picked is All projects');
  f.el.open = true;
  rows('Project')[1].row.click();
  assert.deepEqual(changes.project, ['woodshed']);
  assert.equal(f.el.open, false);
  assert.equal(document.activeElement, f.summary);
  rows('Project')[0].row.click();
  assert.deepEqual(changes.project, ['woodshed', null], 'All projects is none');
});

test('on Everyone the People section has the people filter\'s rows: Everyone, then each person, several picked at once', () => {
  const { f, people, rows, changes, section } = filter();
  people.update({ logins: ['octocat', 'mona'], picked: ['octocat'], counts: { '': 5, octocat: 3, mona: 2 } });
  const text = f.update({ projects: PROJECTS, current: null, listed: LISTED, withPeople: true });
  assert.equal(section('Project').hidden, false);
  assert.equal(section('People').hidden, false);
  assert.deepEqual(rows('People').map(({ text: t, pressed }) => [t, pressed]), [['Everyone5', false], ['@mona2', false], ['✓@octocat3', true]]);
  assert.equal(text.label, '@octocat');
  assert.equal(f.summary.textContent, '@octocat▾');
  f.el.open = true;
  rows('People')[1].row.click();
  assert.deepEqual(plain(changes.people.at(-1)), ['octocat', 'mona'], 'a second person is added');
  assert.equal(f.el.open, true, 'People takes several: the menu stays open');
  rows('People')[2].row.click();
  assert.deepEqual(plain(changes.people.at(-1)), [], 'picked again, they are taken off');
  rows('People')[0].row.click();
  assert.deepEqual(plain(changes.people.at(-1)), [], 'Everyone is none');
  // A project and a person both on: both in the pill.
  f.update({ projects: PROJECTS, current: 'woodshed', listed: LISTED, withPeople: true });
  assert.equal(f.summary.textContent, 'woodshed · @octocat▾');
});

test('with nothing to filter there is no pill: one project and Mine, or one project and no people', () => {
  const { f, section } = filter();
  f.update({ projects: [], current: null, listed: LISTED, withPeople: false });
  assert.equal(f.el.hidden, true);
  f.update({ projects: [], current: null, listed: LISTED, withPeople: true });
  assert.equal(f.el.hidden, false, 'People alone is enough');
  assert.equal(section('Project').hidden, true);
  f.el.open = true;
  f.update({ projects: [], current: null, listed: LISTED, withPeople: false });
  assert.equal(f.el.open, false, 'a pill that goes takes its menu with it');
});

test('a project picked that the console no longer has is All projects', () => {
  const { f, rows } = filter();
  const text = f.update({ projects: PROJECTS, current: 'gone', listed: LISTED, withPeople: false });
  assert.equal(text.on, false);
  assert.ok(rows('Project')[0].pressed);
});

test('Escape closes the menu and goes back to the button; the arrows go from row to row through both sections', () => {
  const { f, people, rows, document } = filter();
  people.update({ logins: ['octocat'], picked: [], counts: { '': 1, octocat: 1 } });
  f.update({ projects: PROJECTS, current: 'docs', listed: LISTED, withPeople: true });
  const key = (k) => (document.activeElement ?? f.summary).dispatch('keydown', { key: k });
  f.summary.focus();
  key('ArrowDown');
  assert.equal(f.el.open, true, 'down on the button opens it');
  assert.equal(document.activeElement, rows('Project')[2].row, 'on the pick');
  key('ArrowDown');
  assert.equal(document.activeElement, rows('People')[0].row, 'into the next section');
  key('End');
  assert.equal(document.activeElement, rows('People')[1].row);
  key('ArrowDown');
  assert.equal(document.activeElement, rows('Project')[0].row, 'round to the top');
  key('ArrowUp');
  assert.equal(document.activeElement, rows('People')[1].row);
  key('Home');
  assert.equal(document.activeElement, rows('Project')[0].row);
  const esc = key('Escape');
  assert.equal(esc.defaultPrevented, true);
  assert.equal(f.el.open, false);
  assert.equal(document.activeElement, f.summary);
});

test('a click outside closes the menu; one inside leaves it open', () => {
  const { f, rows, document } = filter();
  f.update({ projects: PROJECTS, current: null, listed: LISTED, withPeople: false });
  f.el.open = true;
  document.clickOn(rows('Project')[0].row.children[2]);
  assert.equal(f.el.open, true);
  document.clickOn(document.body);
  assert.equal(f.el.open, false);
});

test('a refresh that changes a count keeps the focus on the row someone is on', () => {
  const { f, rows, document } = filter();
  f.update({ projects: PROJECTS, current: null, listed: LISTED, withPeople: false });
  rows('Project')[2].row.focus();
  f.update({ projects: PROJECTS, current: null, listed: [...LISTED, { project: 'docs' }], withPeople: false });
  assert.equal(rows('Project')[2].text, 'docs2');
  assert.equal(document.activeElement, rows('Project')[2].row);
});

test('the choices are kept: People in the address (?by=), the project in the browser under its key', () => {
  const { W } = page();
  assert.deepEqual(plain(W.pickedLogins('?by=octocat,mona')), ['octocat', 'mona']);
  assert.equal(W.byQuery(['octocat', 'mona']), '?by=octocat,mona');
  assert.deepEqual(plain(W.pickedLogins('')), []);
  const source = fs.readFileSync(new URL('./public/session.js', import.meta.url), 'utf8');
  const pick = source.slice(source.indexOf('  function pickProject(name) {'), source.indexOf('  // Each zone\'s dot'));
  assert.match(pick, /window\.localStorage\.setItem\(PROJECT_KEY, name\)/);
  assert.match(pick, /window\.localStorage\.removeItem\(PROJECT_KEY\)/, 'All projects forgets it');
  assert.match(source, /const PROJECT_KEY = 'woodshed-rail-project';/);
  // The head's Filter is fed what the rail keeps: the project read back from that key, and ?by='s people.
  assert.match(source, /railFrame\.filter\.update\(\{ projects, current: railProject\(\), listed, withPeople: !railMine\(\) \}\)/);
  assert.match(source, /railFrame\.people\.update\(\{ logins, picked, counts \}\)/);
  assert.doesNotMatch(source, /rail-projects|projectPicker/, 'the project row under Home is gone');
});
