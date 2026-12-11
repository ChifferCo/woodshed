Home (`/home`, `public/home.js`): what needs the person, at a glance, kept current as their sessions change. Everything
on it is worked out from the session list the page already has (`public/home.cjs`), with no model call, and the only
things it does to a session are **Open** it and, when it is stopped and can start again, **Resume** it.

- **The rail's entry**: first on the rail, under its head and above the project chips and the groups. `Home` in `ink`
  600 at 13px, and at the right end its word in mono 11px 600: `2 need you` in `wait` (sessions that ask the person
  something, as Mine's Needs you counts them), else `1 to merge` in `green`, `1 to fix` in `bad`, else `all clear` in
  `green`; nothing for someone with no session yet. A `line` border and 7px radius, as a card; while Home shows it has
  the open card's `amber` outline (`aria-current="page"`). It shows on Mine and Everyone alike: Home is always the
  person's own sessions.
- **The pane**: the `title` `Home` with the same word beside it, then the summary, then a place left empty for a
  conversation Home may hold later (`home-talk`, hidden: nothing is drawn for it). The **Live** column is on the right,
  320px, on `stopped` with a `line-soft` rule on its left.
- **The summary** is one box (`line` border, 8px radius) of groups, each a `group-label` head on `stopped` with its
  count in a `chip-count` pill, over its rows. In order, the most urgent first, each session in the first that holds it
  and in no other:
  - **Needs you**: a session asking the person something (a question or an approval, live or paused on it). Its name,
    then what it waits on in `sub`, its last message cut to two lines (one paused on it says so, since Resume comes
    first), and a quiet outlined **Open** (`btn-plain`) at the right end. Never orange.
  - **Resume**: on any row whose session is stopped and can start again (a private one, or a shared one still kept),
    the rail's own Resume, outlined as **Open** is (`btn-plain`) and just before it; small at the end of a compact In
    progress line. Never orange on Home: the rail's buttons keep theirs.
  - **Needs a fix**: an open pull request with a failing check or changes requested: its chip (`prChip`, a link to
    GitHub), the session's name, then `Changes requested` or `2 of 46 checks failing`, and **Open**.
  - **Ready to merge**: an open pull request approved, its checks passed and Woodshed's own review or QA not at work on
    it: its chip, the name, `Approved, 46 checks passed`, and **Open**.
  - **In progress · nothing for you yet**: a draft, an open pull request still in review or running its checks, or a
    session at work with none yet. Compact: a line each, its chips, its name and where it stands, no button but Resume.
  - A group with nothing in it is left out. A session done with its turn and waiting for the next message, or stopped
    with no open pull request, is not on Home: the rail's Idle and Stopped say it.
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
  first, then Live under it. **Open** is the row's width, 44px tall, sharing it with **Resume** when there is one. Where the pane is narrower than 860px on a
  desktop, Live goes under the summary too.
