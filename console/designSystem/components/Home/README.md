Home (`/home`, `public/home.js`): the person's orchestrator's conversation on the left, filling the width, and on the
right their **Inbox**: what needs them, kept current as their sessions change, and under its cards every session of
theirs, so any of them opens beside the orchestrator in one click.
Everything in it is worked out from the session list the page already has (`public/home.cjs`), with no model call.
Each item is a card that says what to act on and holds the controls to act; its title or **Open chat** puts that
session's own Chat in the panel, and so does a row of the list under the cards. Only the panel opens one there: the rail navigates on Home as on every other page, a
card's click going to its session's page, and Home's own entry is the rail's open one while Home shows.

- **The rail's entry**: first on the rail, under its head and above the project chips and the groups. `Home` in `ink`
  600 at 13px, and at the right end its word in mono 11px 600: `2 need you` in `wait` (sessions that ask the person
  something, as Mine's Needs you counts them), else `1 to merge` in `green`, `1 to fix` in `bad`, else `all clear` in
  `green`; nothing for someone with no session yet. A `line` border and 7px radius, as a card; while Home shows it has
  the open card's `amber` outline (`aria-current="page"`). It shows on Mine and Everyone alike: Home is always the
  person's own sessions. It stands for the person's orchestrator, which has no card on any list: after `Home`, a 7px
  dot and its word in mono 11px, `working` in `slate`, `running` in `green`, `paused`, `outside hours` or `not started`
  as an empty `meta` ring, nothing while it is off. The word gives way (ellipsis) before the count. Its asking the
  person something counts in the word (`2 need you`) with no card: its question is the conversation's latest message.
- **The pane**: two columns. On the left, filling the width, the `title` `Home` with the same word beside it, the
  orchestrator's line under them, then its conversation (`home-talk`) down to the foot, its box pinned there. On the
  right the **panel** (`home-panel`), 520px on `ground` with a `line-soft` rule on its left. On a narrow pane the panel
  gives way first, down to 300px, before the chat goes under 320px. Under 620px of pane on a desktop (a container
  query on `home-page`, so a wide rail counts too) the two share it half and half, the chat's padding 14px on top and
  16px at its sides, and a card's Answer box shrinks to the card: neither column runs past the pane's edge. A phone's panel is the sheet, whatever the pane.
- **The divider** (`home-split`) on the panel's left rule is the tiles' own (components/Splitter, `.tile-split`): 9px
  to grab with `col-resize`, nothing drawn at rest but the rule, and a 3px `slate` line under the pointer, while dragged
  or focused. A mouse, a pen or a finger drags it (`touch-action: none`), and it is a focusable `separator`
  (`aria-orientation="vertical"`) whose value is the panel's width in px: ← widens the panel and → narrows it by 5% of
  the pane, **Home** gives it its least and **End** its most. Neither side goes under its least: the panel 300px, the
  chat 320px (`home.cjs`, `panelLimits`). A double-click puts back the 520px default. The browser keeps the width for
  the person (`woodshed-home-panel-width:<login>`), one for the **Inbox** and one for **a session's Chat**, which wants
  more room than the cards: each is as it was last left, on a reload too. A window narrower than when it was dragged
  still shrinks the panel first, down to its least. Hiding the panel (▸|) keeps its width, so shown again it is as
  wide as it was. There is no divider on the Inbox's own page, under 620px of pane (the half and half takes over), or
  on a phone.
- **The orchestrator's line** (`home-orch`), in `meta` mono 11px, the chat's header: `Your orchestrator · ` and its
  word, a link to My settings' Home orchestrator group: `Running · until 18:00, your working hours` (or `Running`,
  `Starting`) in `slate`, `Outside your hours`, `Paused` and `Off` in `sub`, `Did not start` in `bad`, `Not started` in
  `amber-ink`. A stopped one has **Resume** after it (`btn-plain btn-sm`, in Red Hat Display, outlined as the Chat's
  Resume is: never orange on Home), which resumes it in place. Then `· TUI · Terminal` while it runs, `slate` links to
  its own page's tabs: its Chat is Home's, and its own address with no tab opens Home. A console with no orchestrator
  has no line.
- **The orchestrator's conversation** (`home-talk`), under a `line-soft` rule: its own Chat (components/Chat), the
  thread filling the column, newest at the foot and followed there, and the composer pinned under it, `Ask about your
  sessions, answer for you, start one…`; its Send is the view's one orange control. Its tool calls are Chat's work
  logs. A stopped one
  shows the conversation it kept, read-only, with `Paused · Read-only. Resume it to write to it.` in the composer's
  place. Off, there is no conversation and no box: one `sub` line, `Turn on the orchestrator in My settings to talk to
  your sessions from here.`, and a line of the same kind while it starts, is outside its hours or has none kept.
- **What moved** (`home-act`): the changes among the person's sessions, in the conversation's time order among its
  messages. Each run of them between two messages is one block, left-aligned in columns on one grid: the time in `meta`
  mono 11.5px, the session's state dot (the rail's), its name in Red Hat Display 600 (`sub`, `ink` on a line that
  matters), then what happened. What needs the person or concerns a pull request stands on its own line, always: it
  asks something, failed, stopped, pushed to its branch, and every pull request line (opened, approved, checks failing
  or passed, merged), the pull request's chip first and the rest beside it, in its tone: `wait` for `asks you
  something`, `bad` for a failing check or changes requested, `green` for checks passed, approved or merged. The
  routine churn (started, working, working again, done with its turn, paused, in review) folds: a stretch of two or
  more between those lines is one line, `15:24–15:30 ▸ Refund flow audit, Write the billing page copy +1 more · 5
  updates`, naming its sessions (three at most), which opens in place on ▸ or a press on the line (`home.cjs`
  `foldActivity`, `foldWords`); a lone routine line stays a line. A session's name opens it in the panel, as a row
  does. Narrower than 460px (a phone, or a wide panel), what happened goes under the name. The page writes them down as
  the list comes in, on any of the console's session pages, and keeps them only while it is open. They are the page's
  alone: never sent to the orchestrator, which a message for each move would wake, at a cost. With no conversation
  shown (off, starting, none kept) they are a block of their own under the note's line.
- **The panel** is the Inbox. Its bar: `Inbox` (`home-inbox-title`, Red Hat Display 600 15px, `ink`) and its count,
  how many sessions it holds, in `wait` mono 12px 600 (none while it is empty); then, on the right, square quiet icon
  buttons (`home-panel-icon`, never orange): **⤢** opens what the panel shows as a page (the Inbox alone at
  `/home?view=list`, whose bar starts with **‹** back to Home; an open session's own page), and **▸|** hides the
  panel, so the chat takes the whole width, remembered in the browser for that person
  (`woodshed-home-panel-hidden:<login>`). While it is hidden, a quiet **Inbox** button on Home's head, with the same
  count, shows it again; a session opened meanwhile (from a link, or an address naming it) shows it until ‹ goes back to the
  Inbox, which is hidden again. There are no tabs: the cards, then the list of every session.
- **Its groups**, in this order, each shown only when it holds something, each a `group-label` head with a 7px dot
  and its count in a `chip-count` pill, over its cards, 8px apart:
  - **Needs you** (`wait` dot): a session asking the person something, a question or an approval, live or paused on
    it. Live ones first: one paused on its question waits for Resume before it can be answered.
  - **Ready to merge** (`green` dot): an open pull request approved, its checks passed and Woodshed's own review or QA
    not at work on it.
  - **Needs a fix** (`bad` dot): an open pull request with a failing check or changes requested.
  Each session is in the first that holds it. The cards follow the rail's project Filter, as the list does: while it
  picks one, only that project's sessions have cards, and the Inbox's count is of them (Home's own word and the rail's
  entry stay of every session). With nothing in them, one `sub` line, `Nothing needs you.` (`Nothing needs you on
  <project>.` while the Filter picks one); with only
  the person's orchestrator asking, a line saying its question is the latest message in its chat. No line sends the
  person to the rail: the list follows.
- **The list** (`home-list`), under the cards after a `line-soft` rule (none when there are no cards above it): `Your
  sessions` in `sub` Red Hat Display 600 13px, then ` · on <project>` while the rail's Filter picks one (the project in
  `ink`). Then the rail's Mine zones, in its order: **Running**, **Idle**, **Finished**, **Stopped**, **Reviews and
  QA**, each only when it holds something (`home.cjs`, `listOf`): the same sessions Mine lists on Home (the rail is on
  Mine there), on the project picked, the latest review or QA run of each pull request, and never the orchestrator.
  Needs you is not among them: its sessions are the cards just above. The rows are flat: the rail nests a session
  under the one that started it, the list puts each in its own zone. A zone's head (`home-zone-head`) is a button as
  the rail's zone head: a 7px dot (`slate` Running, `idle-dot` Idle, `green` Finished, a `meta` ring for Stopped and
  Reviews and QA), its name in `label` caps 11.5px 600, a caret, and its count in a `chip-count` pill at the right
  end. **Stopped** and **Reviews and QA** start folded; a click folds or opens any zone, kept in the browser for the
  person (`woodshed-home-list-folds:<login>`, only what differs from the defaults), the keyboard staying on the head.
  A zone's rows sit in one `line-soft` box, 7px radius, `line-soft` rules between them.
- **A row** (`home-row`), 7px 10px, one line: the rail's status dot (a ring when stopped), the name (`home-row-title`,
  Red Hat Display 600 13px `ink`, cut with an ellipsis), the ownership tag where the rail's card shows one (a question's
  `Slack` and `Production` always, `Assigned` on a shared one someone has, `Private` only while the list mixes private
  and shared), the status word in Red Hat Display 600 12px (`slate` at work, else `sub`: what needs the person is a
  card above), and the newest pull request's chip with its check state (`prChips`, bare, a link of its own). The row is one
  button: its name is a real `<a href="/s/<id>">` stretched over the whole row, whose plain click (and Enter) opens
  the session in the panel, and a click with cmd, ctrl or shift, or the middle button, its page in a new tab; the chip
  sits over it and keeps its link. Hover fills it `slate-tint` and underlines the name; focus is a 2px `amber` ring
  inside it. A stopped row is quiet, as the rail's stopped card: the `stopped` fill, the name at 500. Under 380px of
  panel the status word gives way, and under 330px the plain `Private` tag, so the name keeps room. On a phone a row
  is 44px tall and its name 14px.
- **A card** (`home-item`): the `stopped` fill, a `line` border, `radius-lg`, 10px 12px. Its first line: the PR chip
  (`prChip`, a link to GitHub) on Ready to merge and Needs a fix, the session's name (`home-item-title`, Red Hat
  Display 600 14px, `ink`), and at its right end how long ago what it is about moved, in `meta` mono 11px (`12 min
  ago`: a question from when it was asked; otherwise the session's last message, stop or start). The whole card is
  not one button, since it holds controls: its name is a real `<a href="/s/<id>">` whose plain click (and Enter) opens
  the Chat in the panel, and a click with cmd, ctrl or shift, or the middle button, is the link's own, the session's
  page in a new tab or window. Its controls sit on its last line, `home-actions`, Open chat first, all quiet
  (`btn-plain btn-sm`): nothing on Home is orange but the orchestrator's Send.
  - **Needs you**: its state in `wait` Red Hat Display 600 12.5px, `Paused · asked you a question`, `Needs you ·
    asked you a question`, or the state it is in (`Out of memory`), or whom it asked when that is
    a session (`Asked the session that started it a question`, `Asked another session a question`);
    then the question itself quoted (`home-quote`): a block with a 2px `wait` rule on its left, `ink` 13px, what it
    last said cut to four lines (and to 360 characters, the rest in its chat). With nothing it said to quote, a `sub`
    line says where to answer (`Open its chat to resume it and answer.`). One that runs has an **Answer** box under
    the quote: a one-line `field` that grows, `Answer claude`, and a quiet **Send**; Enter sends, as in Chat, to that
    session as its message box does. One whose screen shows a choice or an approval says under the box, in `sub`
    12.5px, that a message goes in after that is answered. Then **Open chat**.
  - **Ready to merge**: a `meta` line with what the review and checks say, as far as the console has read them
    (`Approved · 46 checks passed`: never more than it knows), then **Open chat** and **View on GitHub ↗**, a `slate`
    link to the pull request in a new tab.
  - **Needs a fix**: what failed, in `bad` mono (`2 of 46 checks failing`, `Changes requested`), and whether its
    session is on it in `meta` (`The session is on it: working`, `The session is not on it yet: done`), then **Open
    chat** and, while it runs, **Tell it to fix**, which sends its session fixed words (what failed, where to read why,
    fix and push); then `fixing…` in `slate` mono 11.5px in its place until the card leaves the group, or 20 minutes
    pass.
  - Sessions that share a pull request are one card (`home.cjs`, `treeOf`): its chip once, then each name, a link
    each, between `meta` dots, the one that started the other first. Never in Needs you, where each asks its own
    question. The cards are flat: the rail shows who started whom. The group's count, the rail's word and the marks
    count sessions.
- **A session's Chat in the panel** (`home-sess`): a card's name, Open chat or a row of the list puts that session's own Chat
  (components/Chat, the same as its Chat tab: the whole thread, work logs, questions, approvals and Needs you answered
  in place, its composer and Stop) in the Inbox's place, under one head row: **‹** back to the Inbox, its name (15px 600, a link to
  its page, cut with an ellipsis) and **⋯**, the rail card's own menu; under them, indented to the name, its pull
  request chip, its status word in Red Hat Display 600 (`wait` when it needs the person, `slate` at work, else `sub`),
  then `TUI · Terminal · Review`, `slate` links to its page on that tab. The address says which session is open,
  `/home?session=<id>`, so a reload or a shared link opens it there again; ‹ takes it out, back to the Inbox where its
  list was scrolled. A session with no
  conversation to show (starting, or stopped with none kept) has, in the Chat's place, `Its conversation shows here
  once it runs. Its page says where it stands.` in `sub`; when it is stopped and can start again (a private one, or a
  shared one still kept), the rail's own **Resume** ends its meta line, quiet (`btn-plain btn-sm`, never orange on
  Home). A stopped one that kept its conversation shows it read-only, with Resume in its foot, as on its page, and
  none on the head. No card has Resume: it is in the Chat.
- **A first visit**, with no session at all on any project (a review or QA run of theirs counts: it shows in the list
  instead): a lead sentence at 18px 600, a numbered list of what Home will show
  (bold `ink` start, `sub` rest, `meta` mono numbers), and a quiet **New session** link-button. Never orange: the rail's
  New session stays the view's one primary action.
- **A card that changed group** (Needs a fix to Ready to merge, say, or one that came in from the rail's In
  progress) is on `amber-tint` for two minutes, with `moved from Needs a fix · 15:41` in `amber-ink` mono over its
  controls. The Inbox changes in place: nothing is posted for it but the mark in the chat.
- **On a phone** Home is a page of its own, as a session's is: the rail behind `‹ Sessions` at its top, then one
  column, the chat, its box at the foot. **Inbox** on its head, with its count, opens the panel as a sheet over the
  whole screen: **‹** at the bar's start closes it (and any session open in it), and a session's Chat has its own
  **‹** back to the Inbox. An address that names a session opens the sheet on it. **▸|** is not there. A card's
  buttons share its width, 44px tall at 14px, and the Answer box is 44px at 16px type.
