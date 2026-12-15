Home (`/home`, `public/home.js`): the person's orchestrator's conversation on the left, filling the width, and on the
right a panel of their sessions, kept current as they change. Everything in the panel is worked out from the session
list the page already has (`public/home.cjs`), with no model call. A row is one button: pressed anywhere, it puts that
session's own Chat in the panel, where Resume is for a stopped one. Its only other controls are Answer on Needs you and
Tell it to fix on Needs a fix.

- **The rail's entry**: first on the rail, under its head and above the project chips and the groups. `Home` in `ink`
  600 at 13px, and at the right end its word in mono 11px 600: `2 need you` in `wait` (sessions that ask the person
  something, as Mine's Needs you counts them), else `1 to merge` in `green`, `1 to fix` in `bad`, else `all clear` in
  `green`; nothing for someone with no session yet. A `line` border and 7px radius, as a card; while Home shows it has
  the open card's `amber` outline (`aria-current="page"`). It shows on Mine and Everyone alike: Home is always the
  person's own sessions. It stands for the person's orchestrator, which has no card on any list: after `Home`, a 7px
  dot and its word in mono 11px, `working` in `slate`, `running` in `green`, `paused`, `outside hours` or `not started`
  as an empty `meta` ring, nothing while it is off. The word gives way (ellipsis) before the count. Its asking the
  person something counts in the word (`2 need you`) with no row: its question is the conversation's latest message.
- **The pane**: two columns. On the left, filling the width, the `title` `Home` with the same word beside it, the
  orchestrator's line under them, then its conversation (`home-talk`) down to the foot, its box pinned there. On the
  right the **panel** (`home-panel`), 520px on `ground` with a `line-soft` rule on its left. On a narrow pane the panel
  gives way first, down to 300px, before the chat goes under 320px. Under 620px of pane on a desktop (a container
  query on `home-page`, so a wide rail counts too) the two share it half and half, the chat's padding 14px on top and
  16px at its sides, and a row's buttons and Answer box wrap under its text, the box shrinking to the row: neither
  column runs past the pane's edge. A phone's panel is the sheet, whatever the pane.
- **The orchestrator's line** (`home-orch`), in `meta` mono 11px, the chat's header: `Your orchestrator · ` and its
  word, a link to My settings' Home orchestrator group: `Running · until 18:00, your working hours` (or `Running`,
  `Starting`) in `slate`, `Outside your hours`, `Paused` and `Off` in `sub`, `Did not start` in `bad`, `Not started` in
  `amber-ink`. A stopped one has **Resume** after it (`btn-plain btn-sm`, in Red Hat Display, outlined as the rows'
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
- **The marks of what moved** (`home-mark`): a line per change among the person's sessions, in the conversation's
  time order among its messages, centred, in `meta` mono 11.5px: `15:41 · ` the session's name in `sub` Red Hat
  Display 600 (a link to it), then what happened in `sub`, or in its tone: `wait` for `asks you something`, `bad` for a
  failing check or changes requested, `green` for checks passed, approved or merged. The page writes them down as the
  list comes in, on any of the console's session pages, and keeps them only while it is open. They are the page's
  alone: never sent to the orchestrator, which a message for each move would wake, at a cost. With no conversation
  shown (off, starting, none kept) they are a list of their own under the note's line, left-aligned.
- **The panel**: a bar of tabs across its top (`home-tab`, Red Hat Display 600 13px, `sub`; the picked one `ink` with a
  2px `ink` underline), each with its count in a `chip-count` pill: **Needs you** (`wait` while something asks the
  person), **In progress** and **All sessions**. Needs you holds the Needs you, Needs a fix and Ready to merge groups,
  in that order, under their own heads, and counts their rows together: they are all the person's to act on, and three
  more tabs would crowd 520px. On a panel under 420px (beside a wide rail, half of a narrow pane, a phone's sheet) All
  sessions reads `All`, and the tabs (4px) and the bar (6px) come in at their sides, so the three show whole beside the
  bar's icons, never cut at its edge; under 340px closer still, with 26px icons, down to a 300px panel. Narrower, the
  tabs scroll sideways. All sessions is every session of the person's, the idle and stopped ones too, as one
  group with no head (the tab names it), each row's text its place on Home or its status word, and its ended ones in
  the **Stopped** group at its foot (below). Each tab's count is of all its sessions, the folded ones included: it says
  what it did before the fold, and a stopped session is still the person's. On the bar's right,
  square quiet icon buttons (`home-panel-icon`, never orange): **⤢** opens what the panel shows as a page (the list
  alone at `/home?view=list`, whose bar starts with **‹** back to Home; an open session's own page), and **▸|** hides
  the panel, so the chat takes the whole width, remembered in the browser for that person
  (`woodshed-home-panel-hidden:<login>`). While it is hidden, a quiet **Needs you** button on Home's head, with the
  tab's count, shows it again.
- **A session's Chat in the panel** (`home-sess`): a row, pressed anywhere, puts that session's own Chat
  (components/Chat, the same as its Chat tab: the whole thread, work logs, questions, approvals and Needs you answered
  in place, its composer and Stop) in the list's place, under one head row: **‹** back to the list, its name (15px 600,
  a link to its page, cut with an ellipsis) and **⋯**, the rail card's own menu; under them, indented to the name, its
  pull request chip, its status word in Red Hat Display 600 (`wait` when it needs the person, `slate` at work, else
  `sub`), then `TUI · Terminal · Review`, `slate` links to its page on that tab. The tabs stay: picking one shows its
  list. A session with no conversation to show (starting, or stopped with none kept) has, in the Chat's place, `Its
  conversation shows here once it runs. Its page says where it stands.` in `sub`; when it is stopped and can start
  again (a private one, or a shared one still kept), the rail's own **Resume** ends its meta line, quiet
  (`btn-plain btn-sm`, never orange on Home). A stopped one that kept its conversation shows it read-only, with
  Resume in its foot, as on its page, and none on the head.
- **The list** is one box (`line` border, 8px radius) of groups, each a `group-label` head on `stopped` with its
  count in a `chip-count` pill, over its rows. In order, the most urgent first, each session in the first that holds it
  and in no other:
  - **Needs you**: a session asking the person something (a question or an approval, live or paused on it). Its name,
    then what it waits on in `sub`, its last message cut to two lines (one paused on it says so, since Resume comes
    first, in its Chat: `Paused on its question. Open its chat to resume it and answer.` when it said nothing). Nothing on it is orange: the orchestrator's Send is the view's one primary. One that runs has an **Answer**
    box under its line, the row's width: a one-line `field` that grows, `Answer claude`, and a quiet **Send**
    (`btn-plain btn-sm`); Enter sends, as in Chat. It sends to that session as its message box does. One whose screen
    shows a choice or an approval says under the box, in `sub` 12.5px, that a message goes in after that is answered.
  - **The row** is one link (`home-row-open`): the session's name, a real `<a href="/s/<id>">`, stretched over the whole
    row, so a click anywhere on it opens its Chat in the panel and Tab reaches each row once, Enter opening it. A click
    with cmd, ctrl or shift, or the middle button, is the link's own: the session's page in a new tab or window. The
    row is on `slate-tint` while the pointer is over it, and the keyboard's ring (`amber`) is drawn round the whole row.
    What else it holds sits above it and keeps its own: its pull request chips (links to GitHub), the other names of a
    shared row (each opening its own Chat), **Tell it to fix** and the **Answer** box. No row has Open, Open chat or
    Resume: Resume is in the Chat.
  - **Needs a fix**: an open pull request with a failing check or changes requested: its chip (`prChip`, a link to
    GitHub), the session's name, then `Changes requested` or `2 of 46 checks failing`. A running one
    has a quiet **Tell it to fix** (`btn-plain`) at its right end, which sends its session fixed words (what failed, where to
    read why, fix and push); then `fixing…` in `slate` mono 11.5px in the button's place until the row leaves the group,
    or 20 minutes pass.
  - **Ready to merge**: an open pull request approved, its checks passed and Woodshed's own review or QA not at work on
    it: its chip, the name and `Approved, 46 checks passed`.
  - **In progress · nothing for you yet**: a draft, an open pull request still in review or running its checks, or a
    session at work with none yet. Compact: a line each, its chips, its name and where it stands. A pull request GitHub
    has not answered for yet (one just opened) says nothing of where it stands until it does: its chip, grey, says
    so on hover. All sessions' rows are the same.
  - **Stopped**, at the foot of In progress and of All sessions: their sessions that ended (stopped, failed, merged,
    deleted) and have nothing for the person to act on, in one group, folded until opened. Its head is a button across
    the box, on `stopped`, in the `group-label` type: `Stopped · 14 ▸` (`▾` open), its count of sessions. Opening it is
    remembered in the browser for the person (`woodshed-home-stopped-open:<login>`), for both tabs. Live, queued and
    paused sessions stay in the list above it: a paused one picks up again by itself when sent a message. Needs you,
    Needs a fix and Ready to merge never fold, a stopped session's included: they are the person's to act on. Its rows
    are quiet, as the rail's stopped card: the `stopped` fill, the name at 12px weight 500, and the status word
    (`Stopped`, `Failed`, `Merged`) in place of where its pull request stood. A tab with every session stopped shows the
    group alone.
  - A group with nothing in it is left out. A session done with its turn and waiting for the next message, or stopped
    with no open pull request, is in none of these groups: All sessions lists it, as the rail's Idle and Stopped do.
  - **Nested as the rail is** (`home.cjs`, `treeOf`): in each group, a row sits under the session it was started from
    when the rail nests it there (W.railGroups: a live parent of the person's own), indented 22px with a 2px `line` rule
    down its left, as deep as the rail goes. A parent with no row of its own in the group is a head line: its name
    (13px 600, a link) and `2 of 7 sessions` in `meta` mono 11px, how many of its sessions are under it here against
    the rail's count. A parent that is in the group heads it with its own row, the count after its name. Sessions that
    share a pull request are one row: its chip once, then each name, a link each, between `meta` dots (the one that
    started the other first), with the first's buttons. Never in Needs you, where each asks its own question. The
    group's count pill, the rail's word and the marks still count sessions.
- **Nothing needs you**: with no row in the first three groups, the Needs you tab says so at 18px 600 with a `green`
  ✓, `Nothing needs you`, and in `sub` how many sessions are at work.
- **A first visit**, with no session at all: a lead sentence at 18px 600, a numbered list of what Home will show
  (bold `ink` start, `sub` rest, `meta` mono numbers), and a quiet **New session** link-button. Never orange: the rail's
  New session stays the view's one primary action.
- **A row that changed group** (Needs a fix to Ready to merge, say) is on `amber-tint` for two minutes, with
  `moved from Needs a fix · 15:41` in `amber-ink` mono under its line. The list changes in place: nothing is posted
  for it but the mark in the chat.
- **On a phone** Home is a page of its own, as a session's is: the rail behind `‹ Sessions` at its top, then one
  column, the chat, its box at the foot. **Needs you** on its head, with the tab's count, opens the panel as a sheet
  over the whole screen: its tabs, **‹** at the bar's start to close it, and a session's Chat with its own **‹** back to
  the list. **▸|** is not there. A row is at least 44px tall, **Tell it to fix** is the row's width and 44px tall,
  and the Answer box is 44px at 16px type.
