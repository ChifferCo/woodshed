The divider between two tiles (`public/tileHost.js`, `.tile-split`): dragged, it moves the room between them, and the
browser keeps each layout's sizes (`woodshed-tile-sizes` in localStorage, by the layout's shape: side by side, a main
tile and two, 2×2), so a layout opens as it was last left.

- 9px to grab, over the 6px gap between the tiles, with `col-resize` or `row-resize` as its pointer.
- At rest it is the gap itself, nothing drawn. Under the pointer, while dragged, or focused from the keyboard, a 3px
  `slate` line, 2px radius, down its middle, 8px short of each end.
- No tile is dragged below 15% of the room the divider splits.
- It is a `separator` that takes the focus: ← and → (↑ and ↓ for one between stacked tiles) move it 5% at a time.
- While one is dragged no tile's frame takes the pointer, so a quick drag never ends in a terminal.
