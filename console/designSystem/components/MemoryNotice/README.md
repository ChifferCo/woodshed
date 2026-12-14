# MemoryNotice

A session that ran out of memory, is near its limit, or stopped answering says so in a strip under the pane bar, over
every tab (Chat, TUI, Terminal, Review), so a tab that stopped loading is never left to explain itself
(`console/public/session.js`, `renderMemory`; the words are the console's, `console/memoryNotice.mjs`).

- One strip, full width, on `ground` with a `line` rule under it and a 4px left edge: `bad` for a kill or a session not
  answering, `amber` while it is only near its limit. No fill of a status colour: the edge and the word carry it.
- Line one: the status word in bold (`Out of memory`, `Not answering` in `bad`; `Nearly out of memory` in `amber-ink`),
  then what happened in `ink`, then how long ago in `meta` mono after a `·`.
- Line two, in `sub`: what to do next. The installation's way to give sessions more memory ends it (a provider's
  `memoryRaise`, `console/providerWords.mjs`).
- It never holds a button: Stop and Resume stay where they are, the session's one primary action unchanged.
- The rail says the same with the status word (`out of memory`, `not answering`) on the card, in `wait` while the
  session runs, since its person has to act, and `bad` once its container was killed and it stopped. Near its limit
  is no status of its own: the pane bar's meter is already red, and the strip says it.
