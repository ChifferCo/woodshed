Todos: the person's follow-ups and the team's, in a drawer over any page (`console/public/todos.js`, `console/todos.mjs`).
Opened from the **Todos** button in the rail's foot, after the user menu, or with T (and the palette's Todos).

- The button is quiet: `line` border, `radius-md`, `ink` 600 text, its count of open todos in `slate` mono. Never
  orange, and never yellow: an open todo is not a session that needs you. Its border turns `slate` while the drawer is
  open.
- The drawer comes in from the right over the page, 480px (the whole width on a phone): `ground`, a `line` left
  border and a shadow, as a sheet. Its head is the title, **Mine | Team** (the rail's switch, on `chip-count`) and a
  quiet ✕. Esc or ✕ closes it.
- The list: a box to add one first (a pasted link alone becomes the todo's link), then **Started** (todos with a
  session), **To do**, and **Done · N** folded under a `slate` toggle. Group heads are `group-label`.
- A todo is a card like a rail card (`line` border, `radius-lg`): a `slate` checkbox, its title in `ink` 600 (a
  button that opens it), its links as `slate-tint` mono chips with ↗ (each a new tab), a `meta` mono line (whose it
  is on Team, who added it, steps done, its age), its sessions, then quiet `btn-plain` actions: **Start session** (or
  **Start another session**) and **Hand over…**, or **Take it** on a team todo nobody has. A done todo sits on
  `stopped` with its title struck through.
- A session started from it is a row on `stopped`: the status dot and word as the rail says them (`displayStatus`),
  its name, its newest pull request's number in `meta` mono (✓ once merged), and **Open** (**Answer** when it needs you).
  Its rail card says `Todo <title>` under its line two, a link that opens the drawer on it.
- Opened, a todo is its title (edited in place), its notes, **Sessions** with the view's one primary
  **Start session** (orange), **Steps** (checkboxes, a box to add one), **Linked** (each link's kind as a `slate-tint`
  mono tag, a ✕ to remove it, a box to add one), **History** in `meta` mono, and at the foot **Hand over…** and a
  quiet **Delete**.
- Start session is a form in the drawer: Repo and Agent, as New session offers them, and a prompt left empty to start
  on the todo itself. Its **Start** is the primary; the session opens once it is created.
