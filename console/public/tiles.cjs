// Tiling: what the session page's tiles are, as data. The page shows up to four sessions' panes side by side, each a
// tile, laid out by a tree of splits: `h` puts its two halves side by side, `v` one over the other. The address carries
// the tree (`?tiles=h(abc,v(def:tui,ghi:review))`, `:tab` the tab a tile opens on), so this file reads and writes that
// text, changes the tree (split a tile, replace one, close one), and works out where each tile and divider sits. No DOM:
// tileHost.js draws it, and it loads in node for its test.
(function (root, factory) {
  const tiles = factory();
  if (typeof module === 'object' && module.exports) module.exports = tiles;
  else root.WoodshedTiles = tiles;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';

  const MAX_TILES = 4;
  // Longer than any tree of four tiles can be written (4 ids of 8, 4 tabs, 3 splits): anything longer is not one.
  const MAX_TEXT = 120;
  const ID_RE = /^[0-9a-f]{8}$/;
  // The tabs a tile may open on: the ones a session's ?tab names (sessionTabs.cjs).
  const TABS = new Set(['chat', 'tui', 'terminal', 'applog', 'review']);
  // A view Review had beside it, in a layout or a link kept from then.
  const TAB_ALIASES = { diff: 'review' };
  // A divider moves no further than this towards either edge, so no tile is dragged to nothing.
  const MIN_RATIO = 0.15;

  /** @typedef {{id: string, tab: string|null}} Leaf */
  /** @typedef {{dir: 'h'|'v', a: Node, b: Node}} Split */
  /** @typedef {Leaf|Split} Node */

  const isSplit = (node) => Boolean(node && node.dir);
  const leaf = (id, asked = null) => {
    const tab = Object.hasOwn(TAB_ALIASES, asked ?? '') ? TAB_ALIASES[asked] : asked;
    return { id, tab: TABS.has(tab) ? tab : null };
  };

  /**
   * Reads `?tiles=`. Strict: anything that is not a tree of at most four tiles, each split exactly two halves, is null,
   * whole. A tab that is not one is dropped from its tile, and an id given twice keeps its first tile.
   * @param {unknown} text
   * @returns {Node|null}
   */
  function parse(text) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT) return null;
    let at = 0;
    const seen = new Set();
    let count = 0;
    function node(depth) {
      if (depth > MAX_TILES) throw new Error('too deep');
      const dir = text[at];
      if ((dir === 'h' || dir === 'v') && text[at + 1] === '(') {
        at += 2;
        const a = node(depth + 1);
        if (text[at] !== ',') throw new Error('a split has two halves');
        at += 1;
        const b = node(depth + 1);
        if (text[at] !== ')') throw new Error('a split has two halves');
        at += 1;
        if (!a) return b;
        if (!b) return a;
        return { dir, a, b };
      }
      const id = text.slice(at, at + 8);
      if (!ID_RE.test(id)) throw new Error('not an id');
      at += 8;
      let tab = null;
      if (text[at] === ':') {
        const m = /^[a-z]{1,12}/.exec(text.slice(at + 1));
        if (!m) throw new Error('not a tab');
        tab = m[0];
        at += 1 + m[0].length;
      }
      count += 1;
      if (count > MAX_TILES) throw new Error('too many tiles');
      // The same session twice is one tile: the second goes, and its split with it.
      if (seen.has(id)) return null;
      seen.add(id);
      return leaf(id, tab);
    }
    try {
      const tree = node(0);
      return at === text.length ? tree : null;
    } catch {
      return null;
    }
  }

  /** @returns {string}  the tree as `?tiles=` writes it */
  function serialize(node) {
    if (!node) return '';
    if (isSplit(node)) return `${node.dir}(${serialize(node.a)},${serialize(node.b)})`;
    return node.tab ? `${node.id}:${node.tab}` : node.id;
  }

  /** @returns {string}  the tree's shape alone, without its sessions: what divider sizes are kept by */
  function shape(node) {
    if (!node) return '';
    return isSplit(node) ? `${node.dir}(${shape(node.a)},${shape(node.b)})` : '*';
  }

  /** @returns {Leaf[]}  the tiles, left to right and top to bottom as the tree has them */
  function leaves(node) {
    if (!node) return [];
    return isSplit(node) ? [...leaves(node.a), ...leaves(node.b)] : [node];
  }

  const ids = (node) => leaves(node).map((l) => l.id);
  const has = (node, id) => ids(node).includes(id);

  function map(node, fn) {
    if (!node) return null;
    if (!isSplit(node)) return fn(node);
    const a = map(node.a, fn);
    const b = map(node.b, fn);
    if (!a) return b;
    if (!b) return a;
    return { dir: node.dir, a, b };
  }

  /** @returns {Node|null}  the tree without the tile of `id`, its split closed up */
  function remove(node, id) {
    return map(node, (l) => (l.id === id ? null : l));
  }

  /** @returns {Node|null}  only the tiles whose id `keep` says yes to: sessions that are gone, or not this person's */
  function prune(node, keep) {
    return map(node, (l) => (keep(l.id) ? l : null));
  }

  /** @returns {Node}  the tile of `id` showing another session, in the same place */
  function replace(node, id, next) {
    return map(node, (l) => (l.id === id ? leaf(next.id, next.tab) : l));
  }

  /** @returns {Node}  the tile of `id` with its tab set */
  function withTab(node, id, tab) {
    return map(node, (l) => (l.id === id ? leaf(l.id, tab) : l));
  }

  /**
   * The tile of `id` split in two, the new session on `side` of it.
   * @param {'left'|'right'|'top'|'bottom'} side
   */
  function split(node, id, next, side) {
    const added = leaf(next.id, next.tab);
    const dir = side === 'left' || side === 'right' ? 'h' : 'v';
    const first = side === 'left' || side === 'top';
    return map(node, (l) => (l.id === id ? { dir, a: first ? added : l, b: first ? l : added } : l));
  }

  /**
   * Where each tile and each divider is, as fractions of the whole (0 to 1), dividers by their place in the tree.
   * @param {Node} node
   * @param {number[]} [ratios]  each split's first half, in the order `splits` lists them; 0.5 where none is given
   * @returns {{tiles: {id: string, x: number, y: number, w: number, h: number}[],
   *            splits: {index: number, dir: 'h'|'v', at: number, x: number, y: number, w: number, h: number}[]}}
   *   a split's box is the room it divides, and `at` where its divider is in it
   */
  function layout(node, ratios = []) {
    const tiles = [];
    const splits = [];
    function place(n, x, y, w, h) {
      if (!n) return;
      if (!isSplit(n)) {
        tiles.push({ id: n.id, x, y, w, h });
        return;
      }
      const index = splits.length;
      const at = clampRatio(ratios[index]);
      splits.push({ index, dir: n.dir, at, x, y, w, h });
      if (n.dir === 'h') {
        place(n.a, x, y, w * at, h);
        place(n.b, x + w * at, y, w * (1 - at), h);
      } else {
        place(n.a, x, y, w, h * at);
        place(n.b, x, y + h * at, w, h * (1 - at));
      }
    }
    place(node, 0, 0, 1, 1);
    return { tiles, splits };
  }

  function clampRatio(r) {
    const n = Number(r);
    if (!Number.isFinite(n)) return 0.5;
    return Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, n));
  }

  /**
   * The tile next to `from` in a direction, for Ctrl+Alt and an arrow: of the tiles on that side whose span overlaps
   * it, the nearest, then the one most in line with it.
   * @param {{id: string, x: number, y: number, w: number, h: number}[]} rects  layout().tiles
   * @param {'left'|'right'|'up'|'down'} dir
   * @returns {string|null}
   */
  function neighbour(rects, from, dir) {
    const me = rects.find((r) => r.id === from);
    if (!me) return null;
    const EPS = 1e-6;
    const horizontal = dir === 'left' || dir === 'right';
    let best = null;
    for (const r of rects) {
      if (r.id === from) continue;
      const gap = dir === 'left' ? me.x - (r.x + r.w)
        : dir === 'right' ? r.x - (me.x + me.w)
          : dir === 'up' ? me.y - (r.y + r.h)
            : r.y - (me.y + me.h);
      if (gap < -EPS) continue;
      const overlap = horizontal
        ? Math.min(me.y + me.h, r.y + r.h) - Math.max(me.y, r.y)
        : Math.min(me.x + me.w, r.x + r.w) - Math.max(me.x, r.x);
      if (overlap <= EPS) continue;
      const offset = horizontal ? Math.abs((r.y + r.h / 2) - (me.y + me.h / 2)) : Math.abs((r.x + r.w / 2) - (me.x + me.w / 2));
      if (!best || gap < best.gap - EPS || (Math.abs(gap - best.gap) <= EPS && offset < best.offset)) best = { id: r.id, gap, offset };
    }
    return best ? best.id : null;
  }

  /**
   * Which part of a tile a point dropped on it names: an edge (the outer quarter on that side) splits it there, the
   * middle replaces it.
   * @param {{x: number, y: number}} p  where in the tile, 0 to 1 across and down
   * @returns {'left'|'right'|'top'|'bottom'|'middle'}
   */
  function dropSide(p) {
    const EDGE = 0.25;
    const d = { left: p.x, right: 1 - p.x, top: p.y, bottom: 1 - p.y };
    const [side, near] = Object.entries(d).sort((a, b) => a[1] - b[1])[0];
    return near < EDGE ? side : 'middle';
  }

  /**
   * The tile to give up for a fifth: the one that went longest without focus, never the focused one.
   * @param {Node} node
   * @param {Record<string, number>} focusedAt  when each tile last had focus; one never focused counts as never
   * @returns {string|null}
   */
  function stalest(node, focusedAt, focused) {
    let pick = null;
    for (const l of leaves(node)) {
      if (l.id === focused) continue;
      const at = focusedAt[l.id] ?? -Infinity;
      if (pick === null || at < pick.at) pick = { id: l.id, at };
    }
    return pick ? pick.id : null;
  }

  /**
   * Divider sizes as the browser keeps them (`woodshed-tile-sizes`), by shape: read strictly, so a value someone
   * else's code or an older page left there is ignored rather than trusted.
   * @returns {number[]}
   */
  function sizesFor(stored, treeShape) {
    const list = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored[treeShape] : null;
    if (!Array.isArray(list)) return [];
    return list.slice(0, MAX_TILES).map(clampRatio);
  }

  /**
   * Whether the page around may hand a tile its session list, and a tile take one: the page, the tile and the list are
   * one account's. Each page names its own login from the console's markup, and the list names whose it is: after an
   * account switch in another browser tab, a tile loaded since is someone else's, and gets nothing of the page's.
   * @param {{page: string|null, tile: string|null, lists: (string|null|undefined)[]}} who  `lists`: the logins the
   *   answers name (the session list's, /api/my's); one that names none says nothing either way
   * @returns {boolean}
   */
  function sameAccount({ page, tile, lists = [] }) {
    if ((page ?? null) !== (tile ?? null)) return false;
    return lists.every((login) => !login || !page || login === page);
  }

  // ---- groups: the tiles the browser remembers, so a plain click on one of their sessions shows them all again ----
  // Kept as the address writes them (`woodshed-tile-groups`, a list of `?tiles=` texts) and read back strictly. A
  // session is in one group at most: a new group takes its sessions out of any other, which then goes.
  const MAX_GROUPS = 8;

  /** @returns {Node[]}  the groups kept, each read as the address is (parse), anything else dropped */
  function readGroups(stored) {
    if (!Array.isArray(stored)) return [];
    return stored.slice(0, MAX_GROUPS).map(parse).filter((tree) => tree && leaves(tree).length > 1);
  }

  /** @returns {string[]}  the groups to keep once `tree` shows: it first, every group sharing a session with it gone */
  function rememberGroup(groups, tree) {
    const mine = new Set(ids(tree));
    const others = groups.filter((g) => !ids(g).some((id) => mine.has(id)));
    return [tree, ...others].slice(0, MAX_GROUPS).map(serialize);
  }

  /** @returns {string[]}  the groups to keep once the group holding `id` is closed down to one tile */
  function forgetGroup(groups, id) {
    return groups.filter((g) => !has(g, id)).map(serialize);
  }

  /** @returns {Node|null}  the group a session is in */
  function groupOf(groups, id) {
    return groups.find((g) => has(g, id)) ?? null;
  }

  return { readGroups, rememberGroup, forgetGroup, groupOf, sameAccount, MAX_TILES, TABS, parse, serialize, shape, leaves, ids, has, remove, prune, replace, withTab, split, layout, neighbour, dropSide, stalest, sizesFor, clampRatio, leaf };
});
