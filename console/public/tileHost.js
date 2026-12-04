// The tiles on the session page: up to four sessions' panes side by side, each a frame of the session's own page with no
// rail (`/s/<id>?embed=pane`), so a tile is a session's pane, unchanged. This draws them as tiles.cjs lays them out:
// each tile's bar (its name, ⤢ to show it alone, ✕ to close it) over its frame, the dividers between them, the focused
// one's edge, and the drop targets while a rail card is dragged over the pane. session.js decides what the tiles are
// (the address, ⌘-click, Open beside) and talks to the frames.
//
// A frame moved in the DOM loads again, so every tile is placed absolutely and stays where it was appended: a new
// layout moves boxes, never a frame.
(function () {
  'use strict';
  const W = window.Woodshed;
  const { h } = W;
  const Tiles = window.WoodshedTiles;
  const SIZES_KEY = 'woodshed-tile-sizes';
  // A divider moved with the keyboard moves this much of its room per arrow.
  const KEY_STEP = 0.05;

  function readSizes() {
    try {
      return JSON.parse(window.localStorage.getItem(SIZES_KEY) || '{}');
    } catch {
      return {};
    }
  }
  function keepSizes(shape, ratios) {
    try {
      const all = readSizes();
      const kept = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
      kept[shape] = ratios.map((r) => Math.round(Tiles.clampRatio(r) * 1000) / 1000);
      window.localStorage.setItem(SIZES_KEY, JSON.stringify(kept));
    } catch {
      // A private window, or storage full: the sizes last as long as the page.
    }
  }
  const pct = (n) => `${(n * 100).toFixed(4)}%`;

  /**
   * @param {{src: (leaf: {id: string, tab: string|null}) => string, titleOf: (id: string) => string,
   *          onFocus: (id: string) => void, onClose: (id: string) => void, onOnly: (id: string) => void,
   *          onFrameLoad?: (id: string, frame: HTMLIFrameElement) => void}} hooks
   */
  function createTileHost(hooks) {
    const el = h('div', { class: 'tiles', hidden: true });
    const tiles = new Map();
    let splitEls = [];
    let tree = null;
    let focused = null;
    let ratios = [];
    let shape = '';

    function tileOf(id) {
      let t = tiles.get(id);
      if (t) return t;
      const name = h('button', { type: 'button', class: 'tile-name', onclick: () => hooks.onFocus(id) });
      const frame = h('iframe', { class: 'tile-frame', title: '', onload: () => hooks.onFrameLoad?.(id, frame) });
      const box = h('section', { class: 'tile-box' },
        h('div', { class: 'tile-bar' },
          name,
          h('button', { type: 'button', class: 'tile-btn', title: 'Show only this session', 'aria-label': 'Show only this session', onclick: () => hooks.onOnly(id) }, '⤢'),
          h('button', { type: 'button', class: 'tile-btn', title: 'Close this tile', 'aria-label': 'Close this tile', onclick: () => hooks.onClose(id) }, '✕')),
        frame);
      const wrap = h('div', { class: 'tile', 'data-tile': id }, box);
      t = { wrap, frame, name, loaded: false };
      tiles.set(id, t);
      el.append(wrap);
      return t;
    }

    function place() {
      if (!tree) return;
      const { tiles: rects, splits } = Tiles.layout(tree, ratios);
      for (const r of rects) {
        const t = tiles.get(r.id);
        if (!t) continue;
        Object.assign(t.wrap.style, { left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) });
      }
      // One divider per split, made again only when the shape changes: a drag holds its own.
      if (splitEls.length !== splits.length) {
        for (const s of splitEls) s.remove();
        splitEls = splits.map((s) => divider(s.index));
        el.append(...splitEls);
      }
      for (const s of splits) {
        const d = splitEls[s.index];
        d.classList.toggle('is-h', s.dir === 'h');
        d.classList.toggle('is-v', s.dir === 'v');
        d.setAttribute('aria-orientation', s.dir === 'h' ? 'vertical' : 'horizontal');
        d.setAttribute('aria-valuenow', String(Math.round(s.at * 100)));
        if (s.dir === 'h') Object.assign(d.style, { left: pct(s.x + s.w * s.at), top: pct(s.y), width: '', height: pct(s.h) });
        else Object.assign(d.style, { left: pct(s.x), top: pct(s.y + s.h * s.at), width: pct(s.w), height: '' });
      }
    }

    // A divider: dragged, or moved with the arrows once focused. Its frames take no pointer while it is dragged, or the
    // first one the pointer crosses would take the move.
    function divider(index) {
      const d = h('div', { class: 'tile-split', role: 'separator', tabindex: '0', 'aria-label': 'Resize the tiles', 'aria-valuemin': '15', 'aria-valuemax': '85' });
      const room = () => {
        const split = Tiles.layout(tree, ratios).splits[index];
        const box = el.getBoundingClientRect();
        return { split, left: box.left + split.x * box.width, top: box.top + split.y * box.height, width: split.w * box.width, height: split.h * box.height };
      };
      const set = (r) => {
        const next = [...Tiles.layout(tree, ratios).splits.map((s) => s.at)];
        next[index] = Tiles.clampRatio(r);
        ratios = next;
        place();
      };
      d.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        d.setPointerCapture(e.pointerId);
        const r = room();
        el.classList.add('is-resizing', r.split.dir === 'h' ? 'is-resizing-h' : 'is-resizing-v');
        const move = (ev) => set(r.split.dir === 'h' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height);
        const up = () => {
          d.removeEventListener('pointermove', move);
          d.removeEventListener('pointerup', up);
          d.removeEventListener('pointercancel', up);
          el.classList.remove('is-resizing', 'is-resizing-h', 'is-resizing-v');
          keepSizes(shape, ratios);
        };
        d.addEventListener('pointermove', move);
        d.addEventListener('pointerup', up);
        d.addEventListener('pointercancel', up);
      });
      d.addEventListener('keydown', (e) => {
        const { split } = room();
        const back = split.dir === 'h' ? 'ArrowLeft' : 'ArrowUp';
        const on = split.dir === 'h' ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== back && e.key !== on) return;
        e.preventDefault();
        e.stopPropagation();
        set(split.at + (e.key === on ? KEY_STEP : -KEY_STEP));
        keepSizes(shape, ratios);
      });
      return d;
    }

    /**
     * Draws the tiles. A frame is made the first time its session is a tile and dropped once it is not.
     * @param {{tree: object, focused: string}} next
     */
    function update(next) {
      el.hidden = false;
      tree = next.tree;
      focused = next.focused;
      const nextShape = Tiles.shape(tree);
      if (nextShape !== shape) {
        shape = nextShape;
        ratios = Tiles.sizesFor(readSizes(), shape);
      }
      const leaves = Tiles.leaves(tree);
      const wanted = new Set(leaves.map((l) => l.id));
      for (const [id, t] of tiles) {
        if (wanted.has(id)) continue;
        t.wrap.remove();
        tiles.delete(id);
      }
      for (const l of leaves) {
        const t = tileOf(l.id);
        // The tab a tile opens on is set once: the frame keeps its own from there, and says which (tab, in session.js).
        if (!t.frame.getAttribute('src')) t.frame.src = hooks.src(l);
        const title = hooks.titleOf(l.id);
        if (t.name.textContent !== title) t.name.textContent = title;
        t.frame.title = `Session: ${title}`;
        const on = l.id === focused;
        t.wrap.classList.toggle('is-focused', on);
        t.name.setAttribute('aria-current', on ? 'true' : 'false');
      }
      place();
    }

    function clear() {
      for (const t of tiles.values()) t.wrap.remove();
      tiles.clear();
      for (const s of splitEls) s.remove();
      splitEls = [];
      tree = null;
      shape = '';
      el.hidden = true;
    }

    /** @returns {string|null}  whose tile a frame's window is, for a message it sent */
    function idOfWindow(win) {
      for (const [id, t] of tiles) if (t.frame.contentWindow === win) return id;
      return null;
    }

    /** @returns {{id: string, x: number, y: number, w: number, h: number}[]}  where each tile is, from 0 to 1 */
    function rects() {
      return tree ? Tiles.layout(tree, ratios).tiles : [];
    }

    // ---- drop targets, while a rail card is dragged over the pane ----
    // Frames take every drag event over them, so the targets are a layer over the whole pane, laid out as the tiles are
    // (or as one tile, the session the pane shows alone). It shows on the card's dragstart and goes on its dragend.
    const drop = { el: h('div', { class: 'tile-drop', hidden: true }), mark: h('div', { class: 'tile-drop-mark' }), zones: [], onDrop: null };
    drop.el.append(drop.mark);
    document.body.append(drop.el);
    const sideBox = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5], middle: [0, 0, 1, 1] };
    function where(e) {
      for (const z of drop.zones) {
        const b = z.box;
        if (e.clientX < b.left || e.clientX >= b.left + b.width || e.clientY < b.top || e.clientY >= b.top + b.height) continue;
        return { zone: z, side: Tiles.dropSide({ x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }) };
      }
      return null;
    }
    drop.el.addEventListener('dragover', (e) => {
      const at = where(e);
      if (!at) {
        drop.mark.hidden = true;
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const [x, y, w, ht] = sideBox[at.side];
      const b = at.zone.box;
      drop.mark.hidden = false;
      drop.mark.dataset.side = at.side;
      drop.mark.textContent = at.side === 'middle' ? 'Open here' : `Open ${at.side === 'left' || at.side === 'right' ? 'on the' : 'at the'} ${at.side}`;
      Object.assign(drop.mark.style, { left: `${b.left + x * b.width}px`, top: `${b.top + y * b.height}px`, width: `${w * b.width}px`, height: `${ht * b.height}px` });
    });
    drop.el.addEventListener('dragleave', (e) => { if (e.target === drop.el) drop.mark.hidden = true; });
    drop.el.addEventListener('drop', (e) => {
      const at = where(e);
      const onDrop = drop.onDrop;
      endDrag();
      if (!at || !onDrop) return;
      e.preventDefault();
      onDrop(at.zone.id, at.side);
    });

    /**
     * @param {{pane: HTMLElement, alone: string|null, onDrop: (targetId: string, side: string) => void}} args  `alone`
     *   is the session the pane shows by itself when nothing is tiled
     */
    function beginDrag({ pane, alone, onDrop }) {
      const box = (tree ? el : pane).getBoundingClientRect();
      const list = tree ? rects() : alone ? [{ id: alone, x: 0, y: 0, w: 1, h: 1 }] : [];
      if (!list.length || box.width === 0) return;
      drop.zones = list.map((r) => ({ id: r.id, box: { left: box.left + r.x * box.width, top: box.top + r.y * box.height, width: r.w * box.width, height: r.h * box.height } }));
      drop.onDrop = onDrop;
      Object.assign(drop.el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      // The layer is fixed at the pane's place, and its marks are placed in the window: they are put back in its own.
      drop.mark.style.translate = `${-box.left}px ${-box.top}px`;
      drop.mark.hidden = true;
      drop.el.hidden = false;
    }
    function endDrag() {
      drop.el.hidden = true;
      drop.onDrop = null;
      drop.zones = [];
    }

    return {
      el, update, clear, idOfWindow, rects, beginDrag, endDrag,
      frameOf: (id) => tiles.get(id)?.frame ?? null,
      ids: () => [...tiles.keys()],
      shows: () => Boolean(tree),
    };
  }

  W.createTileHost = createTileHost;
})();
