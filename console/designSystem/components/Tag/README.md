A tag is a small uppercase label on a card's first line, to the right of the title. It says who owns the session, not what state it is in.

- **Assigned**: outlined, `slate`. **Private**: filled `private` with `private-ink` and a CSS lock. **Unassigned**: `stopped` fill, `sub` text.
- **Slack**: filled `private` with `private-ink` and no lock, on a question asked of the bot in Slack. Only its asker
  opens it in the console, and it sits on their Mine; anyone in its Slack thread follows up there, which is why it has
  no lock. Its title says both.
- **Production**: filled `prod` with `prod-ink` and the same lock, on a private session that has seen production data
  (console/mcpRelay.mjs), in place of Private: it is still its owner's alone, and this says more. It shows on every
  such card, even on a rail that would leave Private out, and on its pane bar as **Production data**, after the status
  word. Its title says since when, what the session still reaches and that all it kept is deleted when it is removed.
- Filled means private, outlined means assigned.
- Tags and status words never share a color. Status is `wait`, `slate`, `green` or `bad`; ownership is `slate` outline, `private`, `prod` or grey.
- PR chips share the row's look (`chip` type): green only when the console read it as open, `bad` with ✗, and grey (`stopped` ground, `sub` text) for a draft, for one whose state the console has not read (GitHub failed, or another repo's pull request; its tooltip says so), and for the `+N` chip, first, for the older pull requests a card has no room for (RailCard). Grey is the chip's base look and green its `is-open` state, so a chip with no state never looks open.
- The consumer provides the tag word. Keep it one word, except where the Assigned tag is the assignee's name in sentence case: on Everyone, and on Mine for a session you started that someone else has.
