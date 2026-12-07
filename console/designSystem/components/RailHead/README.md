The rail's one-row head: the Mine | Everyone switch, the People filter, and + New session.

- The switch is two links (`/` and `/all`), the open one on `ground` with a small shadow over a `chip-count` track. Where there is one list (no shared sessions for you, or a console one person uses), the switch gives way to the words My sessions (`rail-only`).
- People is a pill (`radius-pill`) shown on Everyone only; it reads "People" when nobody is picked.
- + New session is the primary button, right-aligned, always enabled. It needs about 360px with the People filter shown.
- In the desktop app on macOS the row starts 80px in, after the window's traffic lights, and is the handle the window is
  dragged by (its controls are not). The rail is 412px there, so the row keeps its 10px to spare (`desktop/windowChrome.mjs`).
- On Mine, + New session carries your running sessions against your limit (`2/3`) after a divider. Everyone's row has no room for it, so the team's count is in the button's tooltip.
- With more than one project, a project dropdown under the head (`rail-projects`), so the row stays one line however many projects there are. Closed, it is a pill (`radius-pill`, `ink` on `ground`, an `amber` border while open or hovered) with the picked project's `proj-*` swatch, its name (All projects when none is picked) and how many sessions the rail shows on it. Open, a list as People's: All projects with its count, then each project with its swatch, name and count; the picked row is `aria-pressed`, on its `proj-*-tint` fill (`chip-count` for All). Picking closes it; Escape or a click outside closes it too. It sits above Everyone's status chips on a phone. The pick is kept in the browser; one naming a project that is gone is All. No row on a rail with no sessions.
- The user menu is not here. It is in the footer and opens upward.
- The consumer provides the open view and the people list.
