A settings change the command line asked for, waiting for the person's own yes (`public/configConfirm.js`,
`console/configConfirm.mjs`): the command line's sign-in may be an agent's, so it can ask and never make one.

- The `confirm` dialog (`components/TextDialog`'s look), opened over whatever page is open as soon as the change is
  asked, and by the link the command line prints (`/settings?confirm=<id>`).
- A heading that says what is asked: **Confirm a change to your settings**, or **Confirm 3 changes to your settings**.
  A change to Console settings (an admin's, `config --scope console`) says **Confirm a change to Console settings**
  (**Confirm 2 changes to settings** when both kinds wait), and its `sub` line adds that Console settings apply to everyone
  on this console. A change to the settings of the program the console runs in (its `hostSettings`) is named by that
  program's label (**Confirm a change to Organization settings**), its rows `<label> › …`, and its note follows.
- A `sub` line naming the sign-in that asked, as My settings lists it ("Asked through your command line sign-in
  “mia-laptop”, which an agent may be using"), and that nothing changes unless they confirm.
- Each change is the `confirm-rows` table: **Setting**, **Now** (`meta`, struck through) and **After** (`amber-ink`,
  600), in the console's words for the setting and its values, never the agent's. With several, each is a `toggle-row` box: its
  checkbox, "Asked 1 min ago" as the label, then its table; all ticked, the whole box the click target, and an
  unticked one is denied with the rest.
- A `sub` line with when it expires (10 minutes).
- **Deny** quiet (**Deny all** for several), then **Confirm** as the one primary action (`btn-primary`; **Confirm all
  3**, or **Confirm 2** when one is unticked). The dialog opens with focus on Deny, and Confirm is disabled for its first
  second: a key pressed in a terminal as it opens is never the yes.
- Escape closes it for now: it opens again when the tab is focused, or on the next page, until it is answered or
  expires. A route that refuses the change on Confirm is a toast, **Not changed: <its reason>**, with what was made first
  when a batch was only partly made (**Changed 1; Not changed: <its reason>**); a yes is **Changed**,
  a no **Denied: nothing changed**.
