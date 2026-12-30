The Chat tab (`public/chat.js`): a running session's conversation, read from the agent's own record of it, in place of
its terminal; and a stopped session's, as it kept it at its last save, read-only. One column, at most 800px wide and centred in the pane, on `ground`, over a composer pinned to the foot.
Home holds two more (components/Home): the person's orchestrator's, the same thread and composer filling Home's left
column, its box saying what it is for and the focus left where it was when it shows, with the page's marks of what moved
among its messages; and, in Home's panel, any session's own, unchanged, opened from a row's Open chat.

- **The page's marks** (`marks`): lines a page draws among the messages, each before the first message written after
  it, and the rest after the last. They are no part of the conversation and are never sent to the agent: Home's, of
  what moved among the person's sessions, are its only ones. The Chat tab has none.

- **A day line**: before the thread's first item, and wherever two items are more than half an hour apart or on two
  days, a note's words (`meta` mono, 11.5px) centred between two `line-soft` rules: `Today · 09:12`, `Yesterday ·
  18:40`, or for an older day its date (`Mon, 21 Dec · 09:12`, with the year when not this one's), in the reader's own
  clock. It is no part of the conversation, and a redraw keeps it as it keeps the items.
- **When a message was written, and its Copy**: under each of the person's bubbles (at its right) and each agent reply
  (at its left), in the gap before the next item, the time in `meta` mono 11px (the whole date as its tooltip) and a
  quiet **Copy** in `sub`, `slate` under the pointer, which copies the text as the record holds it (a reply's
  Markdown, unrendered) and says `Copied` in a toast. Shown on hover and while Copy has the keyboard's focus (it is the
  line's tab stop); always on a phone, and wherever the pointer cannot hover, where Copy is a finger's size.
- **The person's message**: on the right, at most 85% of the column, a bubble on `slate-tint` with a `line` border and
  `radius 14 14 4 14`, `ink` text as typed (line breaks kept). One sent from the page that the record does not hold yet
  has a dashed border and a short `meta` mono tag under it: `Sending…`, then `Sent, waiting for claude`; while the
  console holds it because the agent is busy, `Held · goes in after this turn`; `In claude's box` for one a prompt left
  in the agent's box; `Not confirmed` for one whose answer could not be read or came too late; `Not sent` for one the
  session could not take safely. Each but the first two has a quiet **Why?** after it, `sub` and underlined in `line`
  (`slate` once open), which opens the whole sentence under the tag, `sub` 12.5px, right-aligned, and stays open as the
  bubble is drawn again: `Not sent yet: it goes in when claude is back at its prompt` (it stays until the agent's
  record holds it), `In claude's box, not sent: send or clear it in the TUI tab`, `Sent, with no word back on whether
  it went in or waits…` (it waits, as a held one does, until the console says), `No answer in time: it may have gone
  in…` and `Not known whether it went in…` (ten minutes), `Not sent: this session runs a Woodshed that cannot send
  safely. Type it in the TUI tab` (ten minutes).
- **A message from another session** of the person's (`woodshed-session send` or `reply`): never the person's bubble.
  A box across the column on `ground`, a `line` border with a 3px `slate` rule on the left (`radius 8`). Its head is
  `From <the session's name>` in `ink` 600, the name a `slate` link to that session, and at the right how it is related
  in `meta` mono (`started by this session`, `started this session`, `another session of yours`). The message under it
  as the agent's text is drawn (Markdown). Past 10 lines or 700 characters it folds to about six lines fading out, with a
  quiet `slate` **Show all** (**Show less** open). Under it `sub` lines: for one the console typed short, `The whole
  message, N characters, went to <agent> as a file in this session: <path>. Open the sending session.` (the path in
  `code`, the last words a link to the sender: the whole is in this session's file, not on the sender's page), and always `Typed in by
  that session, not by you: <agent> answers it there.`
- **The agent's reply**: plain text on the ground, no bubble, 15px at 1.7, in `prose`, a step softer than `ink`, so
  what leads stands out: bold (700), emphasis, headings (16.5px 700) and inline code are `ink`. Markdown is drawn:
  lists with `meta` markers, a list indented under an item nested in it with a ◦, quotes with a 3px `line` rule in
  `sub`, inline code on `slate-tint` with no border, tables with `stopped` heads, and fenced code in a `line` box
  (`radius 8`) whose head is the language in `meta` mono, a quiet **Wrap** in `sub` and a `slate` **Copy**. Wrap
  (`aria-pressed`) wraps the block's long lines in place of scrolling them, `slate` on `slate-tint` while on, and a
  block stays wrapped as its reply is drawn again. Links are `slate`, underlined at half
  strength, and only http(s) or mailto; a link or code inside bold is drawn as one.
- **A work log**: the tool calls between two messages, one box on `stopped` with a `line` border (`radius 8`). Its
  line is a ▸ then what was done, in words (`Ran 3 commands, edited 2 files`), `ink` 600, and `N failed` in `bad` mono
  at the right. Open, each call is a mono row: the tool's name in `slate`, what it was asked in `sub` (cut to a line),
  and `failed` in `bad`. A click on a row opens it to the whole of what it was asked, wrapped, in `ink`, and again
  closes it; `slate-tint` under the pointer. A drag that selects its text opens nothing, so a command can be copied. The
  tool's name is the row's button (described by the call's text), for the keyboard. A row opened stays open as the log
  is drawn again. The log of the turn still running is open, with the `slate` ring; once the turn is over it
  folds, unless the person opened or closed it.
- **What a turn changed**: under the turn's last work log that edited a file, one box on `ground` with a `line` border
  (`radius 8`). Its line is a ▸, `Changed N files` in `ink` 600 (`Changing N files` with the `slate` ring while the
  turn runs), and the turn's `+N −M` at the right, mono, `add` and `del` 600. Open, a row a file in the Diff view's own
  file row (`rv-file`: a `line` border, `radius 6`, mono 12px, the folder in `meta`, the name in `ink` bold, a `new`,
  `deleted` or `rewritten` tag, its counts), each folding open to its edits' hunks in the Diff view's lines: `add-tint`
  and `del-tint` rows, `hunk-tint` heads in `slate`. Long lines scroll inside the hunk box, never the page; a cut edit
  or a rewrite says so in a `sub` line. Under the files a `sub` line with a `slate` link to **Diff**: `Commands
  may have changed files too: see the diff.` when the turn ran a command, since the record holds only what the
  edit tools changed. Open while the turn runs, folded once it is over, unless the person opened or closed it; each
  file starts folded. A file the turn edited several times is one row, its edits' hunks in order and their counts
  summed.
- **A question the agent asked** (claude's AskUserQuestion): its own box, out of the work log, on `ground` with a
  `line` border (`radius 8`). Its head is `claude asks` in `ink` 600 and, at the right, where it stands in `meta` mono
  (`Waiting for your answer`, `Sending your answers…`, `Sent, waiting for claude`, `Answered`, `Not answered`); then
  each question in `ink`, drawn as a reply is (its paragraphs, headings, lists, `code` and links, at 14px): a plan put
  to the person reads as the agent wrote it. A question that is one paragraph is 600, as a short question has always
  been; a longer one stays 400, its headings 700.
  - **Open** (the newest entry, not answered): the card has a 3px `wait` rule on its left, as a message from another
    session has a `slate` one: an unanswered question is the person's to answer, so it is the needs-you colour. Each option is a full-width button, a `line`
    border (`radius 6`) on `ground`, its number in `meta` mono, the label in `ink`; `slate` border on hover. The one
    picked has a `slate` border on `slate-tint` and a `slate` ✓ at the right (`aria-pressed`). An option's description,
    when the agent gave one, is a second line under its label in `sub`, 12.5px, as claude's own picker draws it. A
    question that takes several options has a `Pick any` line under it in `meta`, 12.5px, and each of its buttons turns
    on and off. Under the
    options, one more row of the same look with the next number: a borderless field, `Type your own answer` in `meta`,
    for an answer of the person's own (claude's Type something). Its row's border turns `slate` while the caret is in
    it, and it is picked (✓, `slate-tint`) once it holds text; Enter in it sends. On a phone the field is 16px, which
    iOS will not zoom into, and every row is taller (10px padding), for a finger. Under them, one quiet
    `btn-plain` **Send answers** (**Send answer** for one question), off until every question has an answer, and a
    `meta` line: what to do next, and a `slate` text link to the TUI tab. Never orange: Send in the composer stays the
    view's one primary action. At the foot's right, on a keyboard, a quiet `1–4 to pick` in `meta` mono 11px (the last
    number is the own answer's row; none on a phone).
  - **Number keys**: while the open card or a button in it has the focus, a digit picks that option of the question
    the focus is in (else the first one not answered yet), as a click does (a multi-select's turns on or off), set in
    place so the focus stays and the next digit picks again; the status region says `Picked 2` (`Took off 2`). The own
    answer's number puts the caret in its field. A digit typed in that field, or in the composer, is text. A question
    that opens while the conversation is shown takes the focus (the card, `tabindex=-1`, with the focus ring), unless
    the composer holds text or was typed in during the last 2 s; never on a phone, never from elsewhere on the page,
    and not the one already open when the conversation is first read.
  - **Refused**: when the session would not type it (its pane showed another question, or none), a `bad` line over the
    button, `Not answered: <the session's reason>.`, with a `slate` link **Answer in the TUI tab**. The picks stay, to
    send again.
  - **Closed** (answered or declined): no `wait` rule, the plain `line` border; the options as a numbered list in `sub`, the picks sent from here in `ink` 600,
    and an answer of the person's own sent from here after them, in `ink` 600.
- **claude's plan** (plan mode's ExitPlanMode): the question's box (`line` border on `ground`, `radius 8`), its head
  `claude's plan` in `ink` 600 and, at the right, `Waiting for your approval`, `Approved` or `Not approved` in `meta`
  mono, then the plan itself as the agent's reply is drawn (Markdown), at 14px. Its approval is on the Needs you line.
  A plan past 32,000 characters is cut, with a `meta` line saying the TUI tab has the whole plan, and its approval is
  answered there (**Answer in the TUI tab**): the person approves only what they read.
- **Older messages left out**, at the thread's top: the note `Older messages are left out: this shows the newest of a
  long conversation.`, and under it, centred, a small plain button **Load earlier messages** (`btn-sm btn-plain`,
  `Loading earlier messages…` while it reads) while a running session's agent can read back. What it loads is put
  above, with the reader's place kept, and said once in the status region (`Loaded 300 earlier messages`), never made
  live. A read that failed says `Not loaded: <why>.` in `bad`, under the button. A stopped session's note ends `Earlier
  messages were not kept.`, with no button; nor has a session from an image before it.
- **What claude's record keeps of its thinking**, often all it says before a tool call: drawn as a reply is, smaller
  and quieter, 13.5px at 1.6 in `sub`, with no time or Copy. Thinking the record keeps no words of is not shown.
- **A note**, such as `Interrupted` or older messages being left out: centred `meta` mono, 11.5px. A turn Esc or ■ Stop
  cut short says `Interrupted` (claude's and codex's alike); codex's turn ended by No at its approval says `Denied: <the
  command>`. A compaction says `Conversation compacted: the agent carries on from a summary of what came before`, in
  place of the summary, which claude files as the person's message and never is.
- **No record yet**: a running agent at work whose record Chat cannot read shows, in the empty thread's place,
  `claude is at work, and Chat cannot read its conversation yet` in `ink` and a `sub` line that it continues in the
  TUI tab, a `slate` link. Never an empty thread that says nothing.
- **The status line**, over the composer: a word, never a colour alone. `Working` in `slate` 600 with the `slate` ring
  and the turn's clock in `meta` mono, then what it is doing: the running turn's newest tool call as its work log
  reads it, in `sub` mono 11.5px, cut to the line's width (`· running node --test …`, `· editing console/style.css`);
  none while it writes its reply. The status region says `claude is working` once a turn, never each call. `Needs you` is the only `wait`: a `wait` border round the line, the word in
  `wait`, what is asked in `sub`, and an outlined `wait` button. For a question above it reads `claude asks above: pick
  your answers there` with **TUI tab**; for anything else it cannot answer here, **Answer in the TUI tab**. `Claude
  exited` in `ink`. `Not sent` in `ink` when text waits in the agent's box at its prompt (a draft in the TUI tab, or a
  message a prompt cut off), with a plain **TUI tab** button: neutral, not `wait`, since nothing asks for the person.
  Nothing when the agent is done, or once the record ends on an interrupt. A record that ends on an open question is
  Needs you, not Working, whatever the agent's hooks said last.
- **Jump to latest**, over the composer while the reader is further up the thread than its foot's 120px: a pill on
  `ground` with a `line` border and a soft shadow, centred, `slate` 600 at 12.5px. It says `Jump to latest`, and once
  something is drawn in the thread meanwhile, a `slate` dot and `New messages below`. A click takes the reader to the
  foot, and the thread follows what comes in again. Never `wait` or `action`: it moves the reader, it changes nothing.
- **What a screen reader is told**: the thread is a `log` that is not live, since it is drawn again as the agent
  works; one hidden status region says each change once. A reply written since the conversation was first read:
  `claude replied`. The status line's state as it changes: `claude is working`, `Needs you: claude asks: <what>
  Approve or Deny, below the conversation` (`Approve plan or Keep planning` for a plan), `Needs you: claude asks a
  question in the conversation, with options to pick`, `Approved`, `Denied`, `Claude exited`, `Not sent: text waits in
  claude's box`. And what the person does by key or what fails under their hand: `Picked 2`, `Press Esc again to stop
  claude`, `build.log not added: <why>. Retry is on its chip`. Nothing for the agent's turn ending but its reply, and nothing for the state a conversation is
  opened or switched to in, which its page says: only what changes after. A switch, or the Chat no longer shown,
  empties the region, and drops anything the last conversation was about to say. After **Approve** or **Deny** pressed
  here, the focus goes to the composer, since the buttons go with the answer.
- **Not up to date**, over the status line, while a read of the thread failed or has not answered for 15 s: a `line`
  box (`radius 8`), `Not up to date` in `ink` 600, then in `sub` since when and why (`not read since 14:02:11: no answer
  in 30 s. Trying again; the TUI tab shows claude live`), and a quiet `btn-plain` **TUI tab** at the right. Neutral,
  never `wait`: nothing asks for the person. A read given up on (30 s, or the page coming back into view) is asked
  again at once; the line goes with the next read that answers.
- **An approval** (claude's permission dialog, codex's approval, read from the pane): until the pane has been read, the
  Needs you line says `Reading what codex asks…`, with no button; then, with no approval on it, the line to the TUI tab
  above. With one, the line says `codex asks: <its own question>` (claude's with what it is, `Bash command: Do you want
  to proceed?`), then what it would run in a mono box on `stopped` with a `line-soft` border (`radius 6`, the reason
  last; it grows to the whole of what is asked, up to `min(24em, 45vh)` (about 16 lines), then scrolls, so an MCP
  tool's arguments, description and the rule that made it ask are in view before Approve), then three buttons at the right: quiet `btn-plain` **TUI tab** and **Deny**, and **Approve** outlined in
  `wait`, the line's own colour. While one is on its way it says `Approving…` or `Denying…` and both are off; a refusal
  is a `bad` line in the box, `Not answered: <reason>. Answer in the TUI tab.` Once answered, until the agent's state
  moves, the line is `Approved` or `Denied` in `ink` 600 and `· waiting for codex` in `sub`, with no border. Approve is
  never orange or green: it answers the agent, and the session's state is still the one that is coloured. claude's
  plan approval is the same line, `claude asks: Go ahead with the plan above?` with no box (the plan is in the thread),
  and its buttons say **Keep planning** (Esc: claude stays in plan mode, and the person says what to change in the
  composer) and **Approve plan** (claude's `Yes, manually approve edits`, so each edit still asks).
  - **On a phone**, the approval's line is a sheet at the pane's foot, in the same place over the composer, across the
    pane's width: rounded top corners (`radius 16 16 0 0`), a 2px `wait` rule along its top in place of the border
    (needs-you, as the line always is), `ground`, and the `menu` shadow cast up the thread. Its buttons go on their own
    row under what is asked. At the right of `Needs you · claude asks: …`, a quiet **Hide details** in `sub`,
    underlined in `line` (`aria-expanded`, `aria-controls` the box), folds the box of what it would run away, for the
    keyboard and a long command that would leave the thread no room; folded it says **Show details** in `slate`.
    `Needs you`, what is asked and the three buttons stay in view. The fold is that prompt's alone, by its key: another
    approval, and the same one asked again after an answer from here, open unfolded; a state that flickers off Needs
    you and back on the same prompt keeps it. Widened past a phone's width, the line is the desktop's at once (no fold,
    the box shown); narrowed again, the fold is as it was left. A plan's approval, with no box, has none.
    The desktop, and a tile, are as above.
- **The composer**: a `line` box on `ground`, `radius 12`, `amber` border while focused (the focus ring). The field has
  no border of its own, 15px (16px on a phone, which iOS will not zoom). Under it: the agent's name in a mono `line`
  pill only where the box's words do not name it (Home's orchestrator's, `Ask about your sessions…`; `Message claude`
  says it everywhere else), a `meta` hint (`Enter to send · Shift+Enter for a new line` while the box has the focus;
  `Sent when claude ends this turn` while the agent works, focus or not; none on a phone, where the row has no room for
  it), then quiet 32px icon buttons (40px on a phone, for a finger; the paperclip for files,
  the mic, `bad` while it listens), **■** Stop, outlined on `ground`, only while the agent works, and Send, the arrow on
  `action` with `action-ink`: the view's one primary action. Send is `chip-count` with `meta` while there is nothing to
  send. Stop's title says `Esc twice here, or Esc in its terminal`. Files waiting to go are mono chips on `chip-count`
  over the field. While one uploads, its words end with the percent sent (`build.log 42%`) in `sub` (5:1 on `chip-count`; `meta` there is 4.0:1), and a 2px
  `slate` bar along the chip's foot is set to it at each step, with no animation. One that did not go up stays: `build.log · not added` in `bad`, the
  reason in its title (`Not added: <why>`), a `slate` **Retry** (the same file again) and ×; the status region says
  `build.log not added: <why>. Retry is on its chip`. Send waits while a file uploads; a failed one is left out of
  the message and stays in the box with Retry (a message the console refuses comes back beside it), and a toast says
  `Left out of the message: build.log, which did not upload` (not "sent": the console may still refuse the message).
  Only the name is cut short on a narrow chip: the percent or `· not added` stays in view.
- **On a phone, that a message waits**: while the agent works, a line under the composer, `Waits for claude's turn to
  end`, in `meta` at 12px: what the desktop's hint says, which the phone's tools' row has no room for. It is not drawn
  while the agent is not working, so it takes no room then.
- **Keys in the composer**: Enter sends, Shift+Enter is a new line. ↑ in an empty box with the caret at its start puts
  back the person's last message to this conversation (the last one still waiting, else their last in the record), as a
  terminal's history does; it sends nothing, and on a phone, or while the `@` list is open (whose ↑ moves its pick), it
  does nothing. Esc while the agent works shows `Press Esc again to stop claude` on the hint line for 2 s (said to the
  status region too), and a second Esc within it stops the turn, as ■ does: one stray Esc never stops one. Esc while
  the agent is not working does nothing new.
- **Dropping a file**: while a drag that carries files is over the composer, its border is dashed `amber` (its focus
  colour) and `Drop to attach` in `ink` 600 sits centred over it on a veil of `ground`. It goes when the drag leaves the
  composer (not for one of its children), on the drop, and at the drag's end. A drag of text or a link shows nothing. A message the console refuses (a session
  started before Chat could send safely, whose statusd would type it blind) goes back in the field, and a toast says
  `Not sent: <why>`.
- **A stopped session's conversation**: the thread as it was last saved, with nothing live (no Working, no open question:
  one left unanswered says `Not answered`). In the composer's place, a box on `stopped` with a `line` border
  (`radius 12`), padded as the composer is: how it ended in `ink` 600 (`Paused`, `Stopped`, `Failed`, or a shared
  session's word, `Finished`), then in `sub` `Read-only, saved <when>.` (why there is no message box, and how old the copy is) and what Resume does (for an agent that
  keeps no conversation between runs, that Resume starts a new one), and at the right a quiet `btn-plain` **Details**
  (the TUI tab's end, with everything else) and, for a private session, **Resume** on `action`: the view's one primary
  action, as Send is while it runs. A shared session's Resume is on the pane bar, so the box has none. Never `wait`:
  nothing asks for the person.
