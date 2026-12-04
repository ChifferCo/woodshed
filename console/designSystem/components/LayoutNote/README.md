The note a page shows when one of the person's sessions, or their command line, opened a tile on it
(`woodshed-session show`, `console/pageLayout.mjs`; drawn by `public/session.js`, `noteLayout`): "<caller> opened
<session> beside it · Undo".

- It is the toast (`.toast`: `ink` fill, `ground` text, 13px, at the bottom middle), with one action after a `·`:
  **Undo**, in `ground`, 600, underlined (`.layout-note-undo`). Never a second action, and never a colour of its own.
- It stays 8 seconds, longer than a plain toast's 2, so Undo can be reached. A newer one takes its place.
- Undo puts the tiles back as they were before the session opened one, and the focus where it was.
- A page that does not show the caller shows no note: nothing changed there.
