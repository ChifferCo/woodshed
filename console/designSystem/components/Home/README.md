Home (`/home`, `public/home.js`): what needs the person, at a glance, kept current as their sessions change. Everything
on it is worked out from the session list the page already has (`public/home.cjs`), with no model call. A row acts on
its own session (Open, Resume when it is stopped and can start again, Answer, Tell it to fix), and under the summary
the person's orchestrator holds a conversation.

- **The rail's entry**: first on the rail, under its head and above the project chips and the groups. `Home` in `ink`
  600 at 13px, and at the right end its word in mono 11px 600: `2 need you` in `wait` (sessions that ask the person
  something, as Mine's Needs you counts them), else `1 to merge` in `green`, `1 to fix` in `bad`, else `all clear` in
  `green`; nothing for someone with no session yet. A `line` border and 7px radius, as a card; while Home shows it has
  the open card's `amber` outline (`aria-current="page"`). It shows on Mine and Everyone alike: Home is always the
  person's own sessions. It stands for the person's orchestrator, which has no card on any list: after `Home`, a 7px
  dot and its word in mono 11px, `working` in `slate`, `running` in `green`, `paused`, `outside hours` or `not started`
  as an empty `meta` ring, nothing while it is off. The word gives way (ellipsis) before the count. Its asking the
  person something counts in the word (`2 need you`) with no row: its question is the conversation's latest message.
- **The pane**: the `title` `Home` with the same word beside it, the orchestrator's line under them, then the summary,
  then the orchestrator's conversation (`home-talk`). The **Live** column is on the right, 320px, on `stopped` with a
  `line-soft` rule on its left.
- **The orchestrator's line** (`home-orch`), in `meta` mono 11px: `Your orchestrator · ` and its word, a link to My
  settings' Home orchestrator group: `Running · until 18:00, your working hours` (or `Running`, `Starting`) in `slate`,
  `Outside your hours`, `Paused` and `Off` in `sub`, `Did not start` in `bad`, `Not started` in `amber-ink`. A stopped
  one has **Resume** after it (`btn-plain btn-sm`, in Red Hat Display, outlined as the rows' Resume is: never orange on
  Home), which resumes it in place. Then `· Open its
  Chat · TUI · Terminal`, `slate` links to its own page's tabs (TUI and Terminal while it runs): its own address with
  no tab opens Home. A console with no orchestrator has no line.
- **The orchestrator's conversation** (`home-talk`), under a `line-soft` rule: its own Chat (components/Chat), the
  thread in a box of its own up to 62% of the window's height, newest at the foot and followed there, and the composer
  under it, `Ask about your sessions, answer for you, start one…`. Its tool calls are Chat's work logs. A stopped one
  shows the conversation it kept, read-only, with `Paused · Read-only. Resume it to write to it.` in the composer's
  place. Off, there is no conversation and no box: one `sub` line, `Turn on the orchestrator in My settings to talk to
  your sessions from here.`, and a line of the same kind while it starts, is outside its hours or has none kept.
- **The summary** is one box (`line` border, 8px radius) of groups, each a `group-label` head on `stopped` with its
  count in a `chip-count` pill, over its rows. In order, the most urgent first, each session in the first that holds it
  and in no other:
  - **Needs you**: a session asking the person something (a question or an approval, live or paused on it). Its name,
    then what it waits on in `sub`, its last message cut to two lines (one paused on it says so, since Resume comes
    first), and a quiet outlined **Open** (`btn-plain`) at the right end. Never orange. One that runs has an **Answer**
    box under its line, the row's width: a one-line `field` that grows, `Answer claude`, and a quiet **Send**
    (`btn-plain btn-sm`); Enter sends, as in Chat. It sends to that session as its message box does. One whose screen
    shows a choice or an approval says under the box, in `sub` 12.5px, that a message goes in after that is answered.
  - **Resume**: on any row whose session is stopped and can start again (a private one, or a shared one still kept),
    the rail's own Resume, outlined as **Open** is (`btn-plain`) and just before it; small at the end of a compact In
    progress line. Never orange on Home: the rail's buttons keep theirs.
  - **Needs a fix**: an open pull request with a failing check or changes requested: its chip (`prChip`, a link to
    GitHub), the session's name, then `Changes requested` or `2 of 46 checks failing`, and **Open**. A running one has
    a quiet **Tell it to fix** (`btn-plain`) before Open, which sends its session fixed words (what failed, where to
    read why, fix and push); then `fixing…` in `slate` mono 11.5px in the button's place until the row leaves the group,
    or 20 minutes pass.
  - **Ready to merge**: an open pull request approved, its checks passed and Woodshed's own review or QA not at work on
    it: its chip, the name, `Approved, 46 checks passed`, and **Open**.
  - **In progress · nothing for you yet**: a draft, an open pull request still in review or running its checks, or a
    session at work with none yet. Compact: a line each, its chips, its name and where it stands, no button but Resume.
  - A group with nothing in it is left out. A session done with its turn and waiting for the next message, or stopped
    with no open pull request, is not on Home: the rail's Idle and Stopped say it.
  - **Nested as the rail is** (`home.cjs`, `treeOf`): in each group, a row sits under the session it was started from
    when the rail nests it there (W.railGroups: a live parent of the person's own), indented 22px with a 2px `line` rule
    down its left, as deep as the rail goes. A parent with no row of its own in the group is a head line: its name
    (13px 600, a link) and `2 of 7 sessions` in `meta` mono 11px, how many of its sessions are under it here against
    the rail's count. A parent that is in the group heads it with its own row, the count after its name. Sessions that
    share a pull request are one row: its chip once, then each name, a link each, between `meta` dots (the one that
    started the other first), with the first's buttons. Never in Needs you, where each asks its own question. The
    group's count pill, the rail's word and Live still count sessions.
- **Nothing needs you**: with no row in the first three groups, a line at 18px 600 with a `green` ✓, `Nothing needs
  you`, and in `sub` how many sessions are at work, over the In progress group.
- **A first visit**, with no session at all: a lead sentence at 18px 600, a numbered list of what Home will show
  (bold `ink` start, `sub` rest, `meta` mono numbers), and a quiet **New session** link-button. Never orange: the rail's
  New session stays the view's one primary action.
- **A row that changed group** (Needs a fix to Ready to merge, say) is on `amber-tint` for two minutes, with
  `moved from Needs a fix · 15:41` in `amber-ink` mono under its line. The summary changes in place: nothing is posted
  for it but the Live line.
- **Live**: a `group-label` head, then a line per change, newest first: the time in `meta` mono (40px column), the
  session's name in `ink` 600 (a link to it), and what happened in `sub`, or in its tone: `wait` for `asks you
  something`, `bad` for a failing check or changes requested, `green` for checks passed, approved or merged. A line
  from the last minute is on `amber-tint`. The page writes the lines down as the list comes in, on any of the console's
  session pages, and keeps them only while it is open; before the first, a `sub` sentence says none has come yet.
- **On a phone** Home is a page of its own, as a session's is: the rail behind `‹ Sessions` at its top, the summary
  first, then the orchestrator's conversation with its box at the foot, then Live. **Open** is the row's width, 44px
  tall, sharing it with **Resume** or **Tell it to fix** when there is one, and the Answer box is 44px at 16px type.
  Where the pane is narrower than 860px on a
  desktop, Live goes under the summary too.
