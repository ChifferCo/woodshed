A tile is one session's pane among up to four side by side on the session page (`public/tileHost.js`, laid out by
`public/tiles.cjs`). Each holds the session's own pane, unchanged: its pane bar, tabs and buttons, framed from
`/s/<id>?embed=pane`. ⌘-click (Ctrl-click off a Mac) on a rail card or row, **Open beside** in its ⋯ menu, or a card
or row dragged onto the pane makes one. A plain click opens a session alone, or brings back the group of tiles it was last in. On a phone there are no tiles: the others are chips under the pane bar.

- **The tile**: the pane in a `line` box, 6px radius, 3px inside its room on `stopped`, so tiles sit apart by 6px with
  the ground of a rail group between them.
- **Its bar**, 24px, over the pane bar, dark like it in both themes (the pane bar's `bar` ground and `bar-line` foot): the
  session's name, Red Hat Display 600 at 11.5px in `bar-sub`, then ⤢ (**Show only this session**: the session alone, as
  the page always showed it) and ✕ (**Close this tile**), quiet glyph buttons in `bar-sub`, `bar-hover` under the pointer.
  The name is a button too: a click focuses the tile.
- **The focused tile**, the one that gets the keys and the session in the address, has the open session's outline: an
  `amber` border and a 1px `amber` ring, and its name in `bar-strong`. Exactly one tile has it. Its rail card has the
  open card's two-line amber outline; every other tile's card has one amber line (`rcard.is-tiled`). Never orange
  (`action`): focus is not an action.
- **A drop target**, while a rail card is dragged over the pane: the half of a tile the card would take (an edge's
  quarter names that side) or the whole of it (the middle replaces it), as a `slate-tint` box with a 2px dashed `slate`
  border, 6px radius, saying in `slate` 600 where it goes: `Open on the right`, `Open at the top`, `Open here`.
- **A fifth** takes the place of the tile that went longest without focus, and a toast names it: `Replaced “…”: four
  tiles is the most, and it went longest without focus`.
- **On a phone**: the focused tile's pane alone, and under its bar a row of chips, one per tile, on `bar`: a pill with a
  `bar-well-line` border and the title in `bar-ink`, the shown one on `bar-amber-well` with a `bar-amber-line` border
  and `bar-amber` text. A tap shows that one. The row scrolls sideways.
- Keys: Ctrl+Alt (⌃⌥ on a Mac) and an arrow moves the focus to the tile on that side, Ctrl+Alt+W closes the focused
  tile, from anywhere in the page, a terminal or a field included.
