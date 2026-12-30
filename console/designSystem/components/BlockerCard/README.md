Why sessions cannot start on one repo, and how to fix it (`blockerCard` in `public/common.js`, from a blocker of
`databaseGate.mjs`: the console's own database check, or an embedding program's `projectReadiness`).

- Head: the repo in mono, then the word **Needs setup** as a `pill is-warn` (`amber-tint`, `amber-ink`). A status is a
  word: never the pill's colour alone. On Console settings' Repos card the row already names the repo and carries the
  word, so the card drops its head there; a repo that can start says **Ready** (`pill is-ok`).
- The reason: one plain sentence in `ink` that names the repo.
- For an admin: the fix as numbered steps (`cmd-steps`), each a line of text, a link under it as a `btn-plain btn-sm`
  with its label (`↗` when it leaves the console). Never orange: the card is not the view's primary action.
- For anyone else: "Only an admin can fix this.", whom to ask as bold `@login`s, and the message to send in a
  `value-box` with its own **Copy** (`btn-plain`).
- On New session, "Pick another repo above to start a session now." when another repo can be picked. The card takes
  the place of the prompt and Start only: the repo picker above stays, the blocked repo listed with `— needs setup`.
  New session never opens on a blocked repo while another can start.
- `ground` fill, `line` border, `radius-lg`, no shadow. The same card is on My settings' Your databases.
- **Nudged**: when New session is pressed while the card is in the form's place, the page scrolls to it, it pulses once as
  the setup card does (`components/SetupCard`), and a toast says what is in the way. The repo picker takes the focus when
  another repo can be picked.

## Paused sessions at the limit

The same card on New session when its person has as many paused private sessions as Console settings keeps
(`pausedCapCard` in `public/launcher.js`). It takes the place of the prompt and Start, as a blocked repo's does.

- Head: `N paused sessions` in bold, then **At the limit** as a `pill is-warn`.
- The reason: why (each keeps its saved conversation) and the number the console keeps, in `ink`. Then a `sub` line that
  the branches stay on GitHub, and for an admin a link to raise the limit (Console settings, Retention).
- The sessions as `set-rows`, newest first: the title as a link to the session, under it `Paused` (or `Failed`), how long
  ago, and why, as `set-help`; **Remove** at the end of each as a `btn-quiet`.
- **Remove all N** under the list, a `btn-quiet` too, which asks first. Neither is orange: removing is not the view's
  primary action. A `form-note` under them says `Removing 3 of 20…`, or which one was refused.
- **Nudged** as the card above, without the focus on the picker: the limit is the person's, whichever repo is picked.
