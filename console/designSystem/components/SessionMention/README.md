# SessionMention

`@` a session of the person's own in Chat's message box, the session page's Chat tab and Home's orchestrator chat alike
(`public/chat.js`, `public/mentions.cjs`). The picks are kept with the draft, so the phone's message box and Home's
Answer send them as references too.

- **The list**: the `menu` surface (`ground`, `line` border, `menu` shadow) over the box, as New session's `/` list is
  under its field. A head, **Mention a session** in `ink` 600, and on its right what was typed (or `Yours, needs you
  first`) in `meta` `mono`. Under the rows, a `meta` line of the keys on a desktop.
- **A row**: the session's name in `ink` 600, one line; its status, a dot and a word (`needs you`, `working`,
  `waiting`, `done`, the status colors the rail uses); its id in `meta` `mono`; its pull request in `slate`
  `mono` 600. A list narrower than 560px gives each row two lines: name and pull request, then status and id.
  The row Enter picks, and the hovered one, are on `slate-tint`.
- **Order**: needs you, then working and waiting, then done, the latest active first in each. Only the person's own
  private sessions that run or are on their way to: never a stopped or stopping one (a message would resume it), the
  orchestrator, or the session the box is in.
- **The chip in the box**: `@<name>` in `slate` 600 on `slate-tint`, padded by a 2px `slate-tint` shadow so no letter
  moves. Backspace at its end (Delete at its start) takes it off whole, and the browser's undo puts it back. Selected,
  its text stays and the selection is a `slate` wash over it.
- **For a screen reader**: the box names the list (`aria-controls`, `aria-expanded`, `aria-activedescendant`), each row
  says its name, status, pull request and id, and a polite status line says how many match, and each chip added or
  taken off.
- **In the sent bubble** (`slate-tint`): the chip again, on `ground` with a `line` border, a link to that session.
- **Phone**: the list is a sheet from the bottom over a shade, as the ⋯ menu is, with its handle; the box keeps the
  focus, so the keyboard stays up.
- No orange: the list names sessions, it does not act. Yellow only for a session that needs the person.
