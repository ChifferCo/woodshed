# The console

It starts through `providers/console.mjs`, which picks a provider and hands it to `startConsole` in
`console/server.mjs`: `aws` (sessions as Fargate tasks, and the AWS CLI its secrets, Claude homes, databases and
webhook queue go through) or `local` (sessions in docker on the same machine, with none of those yet).
`WOODSHED_PROVIDER` names it; without it, `WOODSHED_LAUNCHER=ecs` means `aws`, and the default `docker` means
`local`. Nothing in `console/` imports a provider.

`console/server.mjs` is dependency-free Node ESM, like Woodshed, and keeps its
look. Every session page is one shell: the rail on the left, and a pane on the right. The rail's head is
one row: a **Mine | Everyone** switch, a **Filter**, and **+ New session**. Each side is a page
of its own: `/all` (Everyone) shows the shared sessions in the pane, with a status filter, and `/` (Mine) shows New
session. The Filter's menu has a section for each filter the rail has: **Project** where the console has more than one,
and on Everyone **People**, which filters Everyone by who has a session (it takes several people; `?by=<login>,<login>` in
the URL). While one is on, the Filter names it and a line under the head says what the rail shows, with a link that
clears it; with nothing to filter there is no Filter. Under the head, the rail's first entry is **Home** (`/home`), with what needs you in a word (`2 need you`,
`all clear`): its page sorts your sessions into Needs you, Ready to merge, Needs a fix and In progress, all from the
session list and its live stream, with no model call (`public/home.cjs`, designSystem/components/Home). Its left
column, filling the width, is your orchestrator's conversation (The orchestrator, below): its own Chat, with its word on
the head linking to My settings, Resume when it is stopped, and among its messages a quiet mark for each change among
your sessions while the page was open, which the page draws and never sends to it. On the right, your **Inbox**: what
needs you as cards, and under them every session of yours. Its head is `Inbox` and its count, then **⤢**, which opens it as a page
(`/home?view=list`), and **▸|**, which hides it, which the browser remembers. The divider on its left edge drags its
width, with a pointer or the arrow keys (Home and End to its limits; neither the panel under 300px nor the chat under
320px), and a double-click puts back the default; the browser keeps a width for the Inbox and another for a session's
Chat, which wants more room, and on a narrow pane or a phone there is no divider. Its groups, Needs you, Ready to merge and
Needs a fix, each shown only when it holds something, hold a card per session (one per pull request for sessions that
share one): a Needs you card quotes the question and has an **Answer** box where a message reaches the session; a
Ready to merge card says what the review and checks say, as far as the console has read them, with **View on GitHub
↗**; a Needs a fix card says what failed and whether its session is on it, with **Tell it to fix** (fixed words: what
failed and where to read why). Each sends to that session as its own message box sends. With no card, `Nothing needs you.` While the rail's Filter picks a project, the cards and the Inbox's count are of
that project's sessions alone (Home's own word stays of all of them). Under the cards,
**Your sessions**: every session of yours in the rail's Mine zones, Running, Idle, Finished, Stopped and Reviews and QA
(Needs you's sessions are the cards above), flat, on the project the rail's Filter picks; a compact row each with its
dot, tag, status word and pull request chip, the whole row one button that opens the session in the panel (cmd or ctrl
for its page in a new tab). Stopped and Reviews and QA start folded; the browser keeps each zone's fold for you
(`woodshed-home-list-folds:<login>`). ‹ back from a session puts the list back where it was scrolled. A card's name, **Open chat** or a row puts that session's own Chat in the
panel, with a way back, its ⋯ menu, links to its page's tabs, and Resume for a stopped one (in the head, or Chat's foot
under a kept conversation); a cmd, ctrl, shift or middle click opens its page in a new tab instead. Only the panel
opens a session there: the rail navigates on Home as on every other page, a card's click going to that session's page
(`/s/<id>`), and its open outline is the page you are on, Home's own entry while Home shows. The address says which
session the panel shows, `/home?session=<id>`, so a reload or a shared link keeps it. On a phone the panel is a sheet over the chat. `/` stays New session. Your avatar menu (My settings, the console's pages, Sign out) is at the foot of the rail and opens upward. Beside it, **Cards | Rows** picks the rail's layout for that browser (`woodshed-rail-layout`): Rows lists each session on one line (title, tag, status word, newest pull request or issue, ⋯) and leaves the rest to its hover card, and Extend to ⋯. A phone keeps its own list, and a touch screen the cards.
A card shows the title and its tag (on Everyone, and on Mine for a session you started that someone else has, the Assigned tag is the assignee's name), then a second line with the status, a name only when the card does not already say it (`from <person>` on a shared session someone else started, on Mine, or one nobody has, on Everyone), and the PR chip at the right end. On a console with more than one project, each card's left edge is its project's colour (the name is in its tooltip), and the head's Filter (**All projects**, then each project with its colour and count) filters the rail to one project, and the `/all` page with it; the browser keeps the pick (`woodshed-rail-project`), and one naming a project that is gone is All. The `/all` page lists and counts what the rail lists on Everyone, its replaced review and QA runs left out alike. How long it ran and who started it are under its Details; the app's button and the
CPU and memory badge are in the pane bar, not on the card. **Assigned sessions.** The person who adds the `woodshed` label, or writes the first `/woodshed` comment, has the shared session
if they *Can be assigned* (a switch per member on People, off for a new member, which needs Sessions from GitHub; an admin
turns it on, see "Sign-in"). A starter who cannot be assigned leaves it unassigned. **Mine** lists your private sessions, the questions you asked the bot in Slack (each with a **Slack** tag; a
stopped one under Stopped), and the shared ones you
started (your label or `/woodshed` comment, on your Claude plan when your switch is on) or that are assigned to you: **Needs you** (sessions asking you something: a question or an approval, live or paused on it), **Running** (working, starting, waiting on a job or in line), **Idle** (done with their turn: the live ones, then those the console paused at its idle or lifetime limit; **Move to Stopped** in a paused card's ⋯ menu marks it stopped by you, which moves it to Stopped and leaves Resume as it was), **Finished** (assigned shared sessions whose pull request is in Slack) and **Stopped**; **Everyone** lists every shared session with **Unassigned** at the top, and no question from Slack: a question you asked is on Mine, with its own **Slack** tag ("Questions from Slack"). Both end with **Reviews and QA**, folded until opened: the review and QA sessions the console starts on pull requests, which run by themselves, so they are never Unassigned and cannot be assigned: no Take it, and no Assign in their ⋯ menu. It lists each one still going and the last ended run of each kind on each pull request; the console takes an ended run off the list once a later run on its pull request replaced it, or its pull request merged or closed (the last QA run stays while the recordings its comment links are kept). A console one person uses has one list of
every session, with no switch, and its head reads **My sessions** (`/all` opens it): one nobody signs in to (it listens on
loopback alone), one whose People list has a single member, or one whose `WOODSHED_ONE_PERSON` is `1`. The setting
decides when set, `0` keeping the two views (the dev console sets it, `DEV_CONSOLE_ONE_PERSON=1` for the one list);
`/api/sessions` says which in `onePerson`. **Take it** on
an unassigned card, or **Assign to me**, **Hand over…** (a dropdown of who can be assigned) and **Unassign** in the card's ⋯ menu, change
who has it; only someone who can be assigned can (`POST /api/sessions/<id>/assign`). A later comment from someone else does not move it, but
someone who can be assigned commenting on an unassigned session takes it. Assignment is a label, not a permission: a shared session stays visible
to everyone with Sessions from GitHub, and a private one cannot be assigned. On an issue's session the GitHub issue follows: the assignee is put on
the issue, a hand over or Unassign takes off the person the console put there, and someone GitHub already had assigned
stays (`console/issueTracking.mjs`). The console's colors, type and rail rules are written down in `console/designSystem/` (tokens, usage rules and component cards); `console/designSystem.test.mjs` fails when its colors differ from `style.css`. `/s/<id>` opens on the tab the session belongs to, with the shed's session pane: a bar
with **Chat**, **TUI**, **Terminal** and **Review** tabs, the title, status, issue,
branch and PR, and the session's buttons. Terminal holds two views, picked under a small switch beside
the tabs while it shows: **Shell** or **App log**; the tab opens the one last open. On the
right: **Invite** (below), one meter for the plan and the machine, **Open ▾** (the plain diff, the editor and the databases' viewers),
the app's button and **Stop**. As the bar narrows the session's name keeps its room: the meter goes first unless
something runs high, then Invite, then Details, Open and the PR chip fold into **⋯**, and on a bar narrower still the
name and status take a row of their own. What the bar leaves out is in Details (the
meter's readings and Invite) or in ⋯. On a phone the rail is the page,
after the standalone shed's: sessions are rows with a star and ⋯ big enough for
a thumb, Shared's status filter is chips above the list, ⋯ opens as a sheet
from the bottom, and **+ New session** is a screen of its own (`/?new=1`).

**Invite**, in a private session's bar, copies `/?new=1&on=PR%20%23123` (the session's PR, or its branch
while it has none and GitHub has it). Whoever opens it signs in first (`/login?next=` keeps the address) and lands on
New session with Work on filled in, to start their own private session on their own Claude. The link holds the PR or
branch alone, so the session stays private. With nothing pushed there is no button, and Details says why.
The settings pages (My settings, Settings with its General and Secrets &
webhooks tabs and any a program embedding the console adds, and People) keep the same frame: a list of them takes the rail's place,
with **‹ Back to sessions** and the avatar menu above it. Webhook events, a log rather than a setting, is in neither the
list nor the menu: Secrets & webhooks links to it, it has a **‹ Secrets & webhooks** link above its title, and Settings
is marked in the list while it is open. Keyboard shortcuts is under the list's This browser group, not the avatar menu.
Each page opens with a **tag for whose sessions it changes** (`Only you`: your My Woodshed sessions; `Everyone`: shared
sessions and the console), and the side list has a **search** at its top (`public/settingsSearch.js`, `settingsIndex.cjs`). The search
lists every section of every page you can open, narrows as you type (`repo`, `token`, `timeout`, `slack`…) and takes
you to the section, on its page. A new card on a settings page needs an entry in `settingsIndex.cjs`
(`settingsIndex.test.mjs` fails when its id is not on the page). Where a name appears on both sides, the card says
whose it is: **My repo settings** and **My session timeouts** are yours; Settings' Sessions card and each repo's Settings are everyone's.
- **TUI** is the agent's own screen, live: claude's (or codex's) tmux, through ttyd on 7681.
- **Terminal** is a plain shell in the repo, beside claude, with the same
  environment. It runs in its own tmux session, `shell`, through a second ttyd
  on 7684 at `/shell/<id>/`, behind the same sign-in and owner checks as the
  TUI's.
- **Diff**, under **Open ▾** (**⋯** on a phone) while the session runs, is what its checkout changes against its merge base with the default branch, uncommitted
  and untracked work included, as plain git diff: no analysis and no GitHub. On Chat and TUI it opens as a
  panel beside the conversation, in a pane at least 800px wide (`sessionTabs.cjs`, `diffBeside`), until **Hide** (or **Open ▾**'s
  **Hide diff**) or a reload of the page; from the other tabs, by a `?tab=diff` link or with less room it takes the whole pane. It is read as it
  opens, on **Read again** and as the agent's turn ends, never on a timer. A file past the review parser's line caps, or past 2 MB of hunks in all, shows
  its counts only. statusd's `GET /diff`
  (`session/sessionDiff.mjs`) builds it with the review's own `worktreeDiff` and `parseUnifiedDiff`, and answers in
  the shape of `console/review.mjs`'s `shapeReview`, so the page draws it with the stopped Review tab's code. Once the
  session stops, Review shows what it pushed.
- `?tab=terminal` opens on Terminal's Shell, `?tab=applog` on its App log, `?tab=review` on Review and `?tab=diff` on
  Diff, which has no tab of its own on the bar.
  With no `?tab`, as from the rail, a session opens on the tab it was last left on in that browser tab
  (`public/sessionTabs.cjs`: sessionStorage, read only by the login that picked it and dropped at sign-out), and on
  one it was never left on, the person's default view: Chat or TUI, one for a desktop and one for a phone (under
  720px), from My settings' Display card (`viewPrefs.mjs`, `GET` and `POST /api/my/session-view`; the console logs
  `viewPrefs: session view changed`). Chat unless they changed it. Resume and Hand off open the session they start
  on that default view too, whatever tab it was left on. Until a tab is picked it follows the window's width. The page
  never writes `?tab` itself: a tab picked lives in the history entry's state, so a reload, Back and Forward keep it
  (the entry's tab wins over its address), and an address only ever carries a link's tab, kept as it came after a pick
  or a fallback (it goes through sign-in as it came, and a ?tab nobody linked to never reaches someone else).
  `?tab=chat` asks for Chat itself, as Open the chat does; a tab remembered as `agent` before TUI's rename
  opens TUI. A tab the session cannot show now opens the view nearest it (Diff once it stopped opens Review,
  Terminal with no shell App log), and TUI otherwise; a remembered one is
  then remembered as the tab it opened. Until the route's lookup answers, the list may be the kept snapshot's, so the tab is held and tried again first.

Both terminals stay connected while another tab shows. A session started from an
image without the second ttyd has Terminal greyed out.

**The terminal page.** Both tabs frame the console's own page, `/static/term.html#term/<id>` (or `#shell/<id>`):
xterm.js, copied into `public/vendor/xterm/` at the versions ttyd 1.7.7 bundles, and `public/terminalPage.js`, which
speaks ttyd's protocol on `/<kind>/<id>/ws`. The page names its files by hash, as every page does, so the browser keeps
it and opening a terminal loads only its websocket. The session's ttyd is the connection alone: no HTTP request reaches
it, so neither its own page nor its `/token` (`/<kind>/<id>/…` answers 404). The websocket's first message is the
console's (`terminalProxy.mjs`): ttyd's credential with the size the page asked for, so the page never holds the
credential. A browser's compression offer goes to ttyd with `client_no_context_takeover` added, and ttyd's answer comes
back with it too should ttyd leave it out, so the browser compresses each message on its own: the console can read that
first message compressed and send its own uncompressed, and nothing after it refers back to bytes ttyd never saw. ttyd's
output stays compressed. The session's `-t` flags (theme, scrollback) reach the page as ttyd's preferences.

tmux sizes the agent's window by the client used last, and only input counts, so after a phone opened a session a
desktop that only scrolls or comes back to the front would stay at the phone's width: the page sends tmux a focus-in on
a wheel, a click or tap, or its window coming to the front (at most every 2 s, and only while tmux asked for focus
events, `focus-events on` in `session/tmux.conf`), which gives tmux that device's size again, and only from a terminal on
screen: one not displayed (a phone on its list, another tab) never takes the window. Nor is a terminal ever fitted below
20 columns or 5 rows: a frame squeezed to nothing for a moment as the page changes would make xterm's fit its 2x1
minimum, tmux would draw every device's screen at 2 columns, and claude's lines would stay that narrow in their history.
The last size stays until the next resize.

**Local echo on the TUI tab.** On a console far from the person each key would show only once the session echoed it,
a round trip later. So while echoes are slow (their median over 60 ms, off again below 45) the page draws each printable
key at the cursor at once, underlined, with a cursor after it, and the session's echo then takes its place, as mosh does
(`public/terminalEcho.cjs` decides, `terminalPage.js` draws over xterm's screen). Backspace over a key not echoed yet
takes it off at once. The keys go to the session as they always did: nothing is held back. An echo that disagrees, or
none within a few echoes' time (a menu's choice, a y/n), drops every prediction, so the screen is whatever the session
drew, and none is drawn again until an echo matches. After Enter, an arrow or a paste the cursor may be anywhere, so
keys are drawn again once that key had an echo and a half's time or one of theirs was echoed. Only on the agent's
terminal, on the main screen as tmux titles it (not a full-screen program or copy mode), with the cursor shown; never on
the Terminal tab. Nearby, echoes are fast and nothing is drawn: the terminal is exactly as it was. The console's
connection to ttyd has Nagle off, so a key and its echo are never held behind an ack.

The page adds the text editor's keys xterm leaves out (`editorKey`). On a Mac, ⌘← and ⌘→ go to the start and end of the
line, as a Mac's own terminals have them: xterm sends nothing for ⌘ with an arrow, so the page sends Home and End
(`ESC [ H`, `ESC [ F`, or `ESC O H`/`F` while the program asked for application cursor keys), which claude, codex and
readline read alike. ⌥← and ⌥→ already go a word back and on (xterm sends `ESC b` and `ESC f` on a Mac), and ⌥⌫ deletes
a word. On the TUI tab, Shift+Enter starts a new line of the message instead of sending it: xterm sends it as Enter, so
the page sends LF (Ctrl+J), a new line to claude and codex (claude's, through tmux, measured with Claude Code 2.1.336).
Not on the Terminal tab, where LF runs the command as Enter does. Selecting with Shift is the agent's own: the browser
does not know what is in the agent's box or where its cursor is.

On a phone (720px wide or less) it works as the shed does there: the sessions
page is the rail, and a session's page is its pane alone, with **‹** back to the
list. The terminal is drawn at 0.7 of its size so about 70 columns fit, and a
key bar under the pane bar sends what a phone keyboard lacks: esc, ↑, ↓, tab,
⇧tab, ⏎ and ^C, with **A−** and **A+** for the size. Keys go to the terminal
frame's xterm without focusing it, so the phone's keyboard stays down. The
pane bar is two rows there: the name over its state, PR and usage, with **⋯**
for the session's details, the app, its databases, the key bar's switch and the
card's own actions; then the tabs.
The size and the key bar's choice are remembered in the browser.

A running session opens on its **Chat** tab unless its person picked TUI as their default view (`public/chat.js`): the conversation as a chat instead of the agent's
terminal. The thread is read from the agent's own record of it, claude's transcript or codex's rollout, through
statusd's `GET /transcript` (session/README.md), every 1.5 s while the agent works or a message waits to show and every
5 s otherwise, with `since` so a record that did not move costs the session a stat. The page keeps the last 8
conversations shown as it read them (`keptRecords` in `public/chatThread.cjs`), by session and start: coming back to one
draws it at once, and its first read only asks whether it moved since. The person's messages are on the
right; the agent's replies are Markdown, read into a tree and built as DOM nodes, never as HTML, with only http(s)
and mailto links (`public/chatThread.cjs`); each run of tool calls between them is one work log, summed up in a line
(`Ran 3 commands, edited 2 files`, `1 failed`) that folds open to the calls, open while it is the turn still running.
Under a turn's last work log that edited a file, **Changed N files** lists what the turn's edits changed, a row a file
with its `+N −M`, each folding open to its hunks in the Diff view's colours, built from the edits the record carries
(statusd's `GET /transcript` gives each edit a small diff: session/README.md). It is open while the turn runs and folded
once it is over. Files a command changed (`sed -i`, a generator) are in no record: a turn that ran one says so, with a
link to **Diff**, which has the whole branch.
The composer under it sends with Enter (Shift+Enter is a new line; on a phone Return is a new line and the arrow
sends), takes files from **📎**, a paste or a drop (to `/tmp/uploads`, their paths added to the message), dictation
where the browser has it, and keeps its draft with the phone's message box. A message shows as sent until the record
holds it, with a short tag (`Held · goes in after this turn`) and a **Why?** that opens the whole reason. Each reply and
each of the person's messages shows when it was written, and **Copy** for its raw text, on hover or focus (always on a
phone); a line marks a new day or a pause of over half an hour, and a code block has **Wrap** beside its Copy.
While the agent works the line over the composer says **Working** with its clock and its newest tool call, from the console's state
or sooner from the record (a turn that ends on the person or a tool, written in the last 90 s and after the console
last said it settled), and **■** stops the turn: `POST /api/sessions/<id>/interrupt`, which types Esc into the agent's
pane (`console: agent interrupted from the page`). claude's questions (AskUserQuestion) are answered in their card:
one option picked for each question (any number, for a question that takes several), or an answer of the person's own
typed in the row under the options, then **Send answers**, `POST /api/sessions/<id>/answer`, which statusd types
into claude's picker only once its pane shows that same question with those options, from the highlighted row, and
checks the pane again after each step (each option turned on, the text shown in claude's Type something row) (`session/panePrompt.mjs`, session/README.md). An approval the pane shows,
claude's permission dialog or codex's approval, is read from the screen (`GET /api/sessions/<id>/prompt`) onto the
**Needs you** line with **Approve** and **Deny**, under the same check. A pane that is not what was answered is a 409
the page shows as `Not answered: <why>` with a way to the TUI tab; the console logs `console: answer typed in from
the page` with the picks' numbers (`own` for an answer of the person's own) or the decision, never their text. A
session whose agent runs in Herdr, which types no text without an Enter, refuses an answer of one's own (`no-typing`),
and anything else the agent asks only in its terminal stays **Answer in the TUI tab**. The agent still runs in its terminal, on
the **TUI** tab (`?tab=tui`; `?tab=agent`, its old name, still opens it): hooks, Remote Control and Resume work as before. A session that is not running has
no Chat tab and shows its start or its end there, unless it kept its conversation: then its Chat shows it read-only.

**The rules, apart from the page.** What a client of the console other than its pages has to get right the same way is in
files with no page in them, scripts for the pages and modules for anything that imports them:
`public/sessionStatus.cjs` (the status word, whether a session waits on its person, what Mine and Everyone list, in
which zone on Mine, which are Unassigned, and which sit under the session that started them),
`public/newSession.cjs` (what New session offers and picks first: agents, permission modes, Claude's models, the project),
`public/chatState.cjs` (what the line over the composer says, the thread's rows and how each stands, what became of a
message sent, how often to read) and `public/chatThread.cjs` (reading the conversation itself). `common.js`,
`launcher.js` and `chat.js` draw what they answer and keep the timers, the reads and the focus. Change a rule in those
files, never in a copy of it in a page's script.

**A question just answered.** The record holds the answer before the console reads the agent anew, so the session still
says Needs you for a question that is over. `askedAfter({ session, record, asked })` in `chatState.cjs` follows it: a client
calls it with each read of the record, and of the session (`record` null then), keeps what it answers, and passes that as
`asked` to `statusLine`, `isWorking` and `threadRows` (each works without it, as before). They then say Working until the
state moves on, the second `checkedAt` newer than the one seen with the answer, or 15 s at most. An approval read from the
pane (`prompt`), the next question and another session's prompt show at once.

**Load earlier messages.** A read of the conversation is its newest 300 entries, from the last 4 MB of the agent's
record (session/sessionTranscript.mjs). While a running session's read left older ones out, the thread's top says so
with **Load earlier messages**, which reads `GET /api/sessions/<id>/transcript?before=<its first entry's id>&limit=300`
(an agent's own `…/agents/<agent-N>/transcript` likewise) and puts what came before the first entry, keeping the
reader's place, and says `Loaded N earlier messages` in the status region. Each entry's `id` is its place in the
agent's own record, the same on every read (session/README.md, `GET /transcript?before=`); the console passes `before`
on only when it is one (letters, digits, `_`, and a dot and its order: a 400 otherwise, never dropped). What was loaded
stays while the conversation is shown: each later read of the newest is joined to it at its first entry's id, and a
read that cannot be joined (the record started again, or moved on past what was shown) is shown alone. A switch to
another conversation drops it. A session's statusd from before `before` answers the newest entries without `earlier:
true`, which the page takes as nothing to read back; an image from before ids gives entries without one, and shows no
button. It works only for sessions started on an image built after it shipped. A read back is a conversation read: the
command line's are cut at a lockdown, and none is made of a tainted session.

**A stopped session's conversation.** At the stop's checkpoint, and every 5 minutes while the agent's record changes,
statusd sends the conversation as Chat draws it to the session API (`POST /conversation`, shared/savedConversation.mjs:
the newest 300 entries, at most 4 MB, the oldest dropped first and the thread saying so). The console keeps the last one
beside the session's own Claude home (`<login>/sessions/<id>/conversation.json`, `_sessions/<id>/conversation.json`,
console/homes.mjs), marks the session (`conversationSavedAt`), and deletes it with the home: the home store's `remove`
takes both, and Forget my Claude home and Remove My Woodshed every one of the owner's. While the session is stopped,
paused or failed, its Chat reads that copy (`GET /api/sessions/<id>/transcript` answers it with `saved: true` and
`savedAt`), with no composer: in its place, how it ended, when the conversation was kept, **Details** (the TUI tab's
end) and a private session's **Resume** (a shared one's is on the pane bar). Once it runs again, Chat reads the live
record, which the copy was made from, so nothing shows twice. The copy holds no more than it shows: a read back from it
(`before`, below) answers no entries with `earlierKept: false`, and its thread says `Earlier messages were not kept.`
A question from Slack, a QA run and a review keep none,
nor does a session that has seen production data: statusd sends nothing once tainted, the session API refuses one
whose lockdown began (409), and the console shows none of a tainted session's. The console logs `sessionApi:
conversation kept` with the entries and bytes, or `conversation refused, the session has seen production data`;
statusd logs `statusd: conversation kept` with `why` (`stop` or `periodic`), `conversation not kept` with the
console's answer, or, after a 404 or 409, `conversation not kept by the console, none sent again`. The stop gives up a
periodic save still on its way, as it does the home's. A save that lands after the session was removed is deleted again
(`sessionApi: conversation dropped, the session was removed as it came in`).

**More than one agent in a session.** The owner of a running My Woodshed session can start another agent in it, beside
its own: the agent switch on the pane bar, after the tabs while Chat or TUI shows (`components/AgentSwitch`), has
**+ Another agent**, a dialog with New session's Agent, Model, Effort and Permissions and an optional first message
(`POST /api/sessions/<id>/agents`, checked as New session checks its form; the console logs `console: another agent
asked for`, and `fleet: another agent allowed in the session` the first time a session runs that agent). Up to three
run beside the session's own, each in the same checkout in a terminal of its own (`session/agents.mjs`): a tmux
session, or a Herdr terminal when the owner's Agent terminal is Herdr, which their own Herdr then shows beside `claude`. The
switch lists them all with their state words and says how many others need you; picking one points Chat at its own
conversation (`/api/sessions/<id>/agents/<agent-N>/transcript`, `send`, `interrupt`, `prompt`, `answer`) and the TUI
tab at its terminal (`#term/<id>?arg=agent-N` on the terminal page, which puts `arg` on its websocket for ttyd's URL
argument). The pick is kept per session in the browser tab.
**Stop** in the switch's menu ends one. An extra Codex agent runs on its owner's Codex sign-in, which the
console sends with that start alone, or on the team's OpenAI key through the console's proxy, which the session may use
only once the agent started (`fleet.allowAgent`), as a Codex session does. To start Grok Build alongside another agent, save an xAI API key on My settings.
The console uses that key for scoped model requests and the session holds only its Woodshed token. Authorization lasts
for that session and ends at lockdown, session stop, or a console restart. After a console restart, stop the extra Grok pane and start a new one to restore access. A saved Grok login and OpenCode provider sign-ins are used in private sessions
started with their respective agent. Extra panes of the same agent can reuse the primary sign-in. Both agents have their own Chat and TUI. Lockdown refuses new proxy requests and cuts in-flight OpenAI calls (`openaiProxy: calls cut at the lockdown`). A Grok model request already forwarded upstream can finish. A shared session, a question, a review and a QA run have none, nor a session
that has seen production data: its lockdown stops them. They last while the session runs: a Resume starts its own
agent alone. The command line can manage extra panes (cli/README.md, "Sessions"): `woodshed session agents <id>` lists them,
`woodshed session agent <id> --agent codex --model … "first message"` starts a Codex pane; CLI starts support Claude Code and Codex. `… stop agent-N` ends one, and
`woodshed session connect <id> --agent agent-N` puts a terminal on one (`x-woodshed-agent` on the terminal pipe,
`console/execPipe.mjs`).

Under claude's terminal on the TUI tab, a phone has a message box
(`public/messageBox.js`): the phone's own keyboard, so autocorrect, dictation
and paste work, **📎** for photos and files, and **🎤** for the browser's speech
recognition (hidden where the browser has none). Files go to `/tmp/uploads` with
nothing typed (`upload?pane=none`); **Send** puts the text and their paths into
claude as one message, through statusd's `POST /send`. Return is a new line. An
unsent draft stays with its session in this tab. A terminal whose connection
dropped (a phone in the background closes it) reconnects by itself once the page
is in front, at most three times a minute; past that it says "Press ⏎ to
reconnect" (`terminalPage.js`).

Review, while the session runs, is the shed's own page and server, run inside
the session: statusd hands `/shed-review/*` to `session/reviewShed/`, which
mounts the shed's `review/index.mjs` unchanged, and the console only carries
`/review?session=claude-<id>` and `/reviews/claude-<id>/...` to it
(`console/reviewProxy.mjs`, which knows nothing of reviews). The tab frames that
page, once, so the chat and open asks survive a tab switch. Opening it takes a
review of the checkout and starts the analysis, the first time the tab opens in
the container and only when the review has none: a reload, a finished or failed
analysis (its **Retry analysis** is yours), or a **Discard** pressed since, runs
nothing (statusd logs `review: analysis on opening` with `started`). A resume is
a new container, so it takes the review again and runs the analysis again. The shed's `gh` calls
act as whoever the session's token belongs to, so writes to GitHub (comments,
verdict, rename, merge, ticking files viewed) are on only in a My Woodshed
session whose owner connected GitHub. In a shared session, or one whose owner
has not connected, the page gets no pull request, so it draws no write control
and no Discussion tab, and the session refuses a GitHub write called directly.
Read-only means GitHub only: anyone who can see a shared session can still start
its analysis, ask and chat, which spend its Claude.

A session with more than one pull request has a review of each. The checkout's, `claude-<id>`, is of the branch checked
out now; each other pull request the session opened has its own, `claude-<id>-pr<n>`, taken from GitHub's head of it
into a detached worktree under `/tmp/woodshed-review-worktrees`, so the checkout and its branches are never touched,
with its own analysis, Q&A, comments, verdict and merge, which go to that pull request. **Pull requests** above the
title links each; asked for the one checked out, the page opens the checkout's. The proxy names the session's pull
requests on its own repo to statusd (`x-woodshed-pulls`, from the session's `prUrls`), and statusd opens no review of a
pull request it did not name (`review: refused, not one of the session's pull requests`); a review of another one logs
`review: pull request review ensured` with the number.

What the page does, from the shed's own review code:
- **The diff** is the checkout against its merge base with the default branch (with the base of its pull request
  instead, when it has one open on another branch, so a stacked one shows only its own change), with
  everything uncommitted and untracked (as `.gitignore` allows), read through a
  scratch index so the session's own is left alone. **Read again** reads it
  afresh.
- **Analyze the change** runs `claude -p` in the session, on its own Claude
  (the owner's plan for My Woodshed, the session's for a shared one), with only
  Read, Grep and Glob and none of the repo's settings or MCP servers. It writes
  an overview, the decisions it makes, how the code is shaped now (with a
  before-and-after drawing when the change rewires how pieces connect), and a
  reading order of the files with a note on each, shown on each file too. It
  is kept under `/tmp/woodshed-review` for the session's life, and says when
  the checkout has moved since.
- **Ask about a line** (its number), **or a file**: claude reads the code to
  answer, in a few paragraphs. **Dictate** adds speech to the editable question or follow-up on browsers
  with speech recognition. Press **Stop** to finish dictating, then send the question when it is ready.
- **Chat** beside it: one message at a time, with the conversation so far, the
  analysis and the files. It can only read; changes are made in the TUI tab.

With GitHub connected in a My Woodshed session, the page also writes to GitHub
as you:
- **Comment** on a line, under its ask box: posted at once, or added to your
  draft review (**Start a review**, then **Add to review**).
- **Submit review**: approve, request changes or comment, with your draft's
  comments if you have any, or **Drop the draft**.
- **Rename PR**: the pull request's title.
- **Merge…**, last: the shed's checks, on a fresh read, then the merge queue
  when the repo has one, or a squash merge pinned to the head it checked.
- **Discussion**: the pull request's description, reviews and comments, and the
  files you have viewed on GitHub.

Once the session has stopped, Review reads GitHub's compare API
(`console/review.mjs`) with the console's App token instead, so it shows what
the session has **pushed**: the files changed against the default branch, each
with its diff, cut at 400 lines. A branch GitHub does not have yet says so.

```bash
WOODSHED_STATE_DIR=/tmp/wsc WOODSHED_IMAGE=woodshed-session \
  WOODSHED_SESSION_ENV_FILE=session-env.json node woodshed/providers/console.mjs
# http://localhost:7690
node woodshed/console/bin/start-session.mjs <issue url> --as <login>
```

## Tiling

On a desktop the pane holds up to four sessions side by side, as a tiling terminal manager does. Each **tile** is a
session's pane, unchanged: the same page, `/s/<id>?embed=pane`, framed with no rail (`public/tileHost.js`, laid out by
`public/tiles.cjs`). A tile is any session the person can open, mine or shared: it draws from the same list as the rail,
so a session someone may not see is no tile of theirs. ⌘-click (Ctrl-click off a Mac) on a rail card, or **Open
beside** in its ⋯ menu, splits the focused tile, the new session on its longer side. A plain click opens a session alone,
as it always did, so nothing changes for anyone who does not tile: a session that is a tile takes the focus instead, and
one in a group of tiles the browser remembers shows that group again, focused on it. The browser keeps each layout shown
as a group (`woodshed-tile-groups` in localStorage, the person's own), a session in one group at most; a group closed
down to one tile is forgotten, while ⤢ keeps it. A card (or a row, in Rows) dragged onto a tile's left, right, top or
bottom edge splits that side, and onto its middle replaces it. A tile's bar has ⤢, that session alone as the page always
showed it, and ✕, which closes it. Layouts are a split in two, side by side or stacked, and splits of those: two side
by side, two stacked, a main tile beside two, and 2×2. A fifth takes the place of the tile that went longest without
focus, and a toast names it. Dividers drag, and the browser keeps their sizes for each layout (`woodshed-tile-sizes` in
localStorage).

The focused tile has the amber outline, gets the keys, and is the session in the address. Ctrl+Alt (⌃⌥ on a Mac) and an
arrow moves the focus to the tile on that side, and Ctrl+Alt+W closes the focused tile (keys.cjs). They are read from
the page and from every frame in it, before xterm, claude or codex see them, and only while the page shows tiles:
otherwise they are the terminal's, as before. ⌘K, ? and ⌘. pressed in a tile are the page around's.

**The address.** The focused session stays in the path, so `/s/<id>` links keep working and open that session alone,
and `?tiles=` holds the layout: `/s/abc?tiles=h(abc,v(def:tui,ghi:review))`, `h` side by side, `v` stacked, and `:tab`
the tab a tile shows, written as the tile's tab changes. A new layout is a history entry, so Back and Forward step
through layouts; moving the focus or a tile's tab changes the address in place. The parameter is read strictly: anything
malformed, more than four tiles, a split of other than two, or a tree without the path's session is no tiling, and the
address loses it; an id the list does not have leaves the tiles once the console has answered. It is never put into the
page's markup.

**One stream.** The page around the tiles keeps the one live stream and the poll ("How the rail keeps up") and passes
each list it gets to its tiles with `postMessage`, and each tile tells the page what it needs (the focus, its tab, a
refresh, a session to open); both check the message's origin and which window sent it. A tile opens no stream and polls
nothing, nor does it push history entries. With four TUI tiles a browser tab holds five long-lived connections to the
console: the stream and the four terminals' websockets. A tile keeps two terminals loaded where the page alone keeps
eight (`terminalCache.js`), and the page drops its own while tiles show. Chat in a tile without the focus reads the
conversation three times less often, and at once when it gets the focus.

**On a phone** (720px wide or less) nothing tiles: a tiled link opens its focused session, and the others are chips
under the pane bar, one tap each. A tile is never a phone's, however narrow: its page has `html.is-tile`, and the
phone's rules in `style.css` leave it out.

### A session opening a tile

A session, or the person's own command line, opens a session beside another on the person's open console page:
`woodshed-session show <id> [--beside | --below | --replace] [--tab chat|tui|terminal|review]` from a session (asked
"open the review next to this one"), and `woodshed session show <id> …` from the command line (`pageLayout.mjs`).

- **The routes.** `POST /sessions/show` on the session API, with the session's start token alone, as the other
  `/sessions` routes take it ("Sessions that start sessions"): never its `SESSION_TOKEN`, a page's cookie, or a call
  with an Origin. A session with no start token cannot call it: a shared session, a question, a review, a QA run, one
  that has seen production data. `POST /api/cli/show` takes the command line's token alone (`wsc_`), which a page's
  cookie never reaches. Both act as the person (the session's owner, or the token's), and `{"id", "where"?, "tab"?}`
  names a session that person can open, by the check `/s/<id>` makes (`findFor`); `where` is `beside` unless said.
- **The push.** The console sends a `layout` event, `{request, caller, open, where, tab}`, on that person's own
  `/api/sessions/live` streams alone (`liveSessions.sendTo`), each signed in again before it goes, as every send is: no
  other person's page, and no connection of its own. `caller` is the calling session, `null` from the command line.
- **The page.** A page that shows `caller` in a tile opens `open` beside, below or in place of that tile, on `tab`
  (with none, the tab the person picked on My settings), keeping the person's focus where it was, and says so in a short note with Undo (`designSystem/components/LayoutNote`): "<caller> opened <open>
  beside it · Undo". A page that does not show the caller does nothing. With no caller, the page uses its focused tile.
  Each page answers `POST /api/layout/ack {"request", "shown"}` with its cookie, and the verb waits for those answers,
  3 s at most, to say `shown on 1 page` or `not shown: no open page has this session` (exit 1). A page in a
  background tab holds no stream ("How the rail keeps up"), and a page that went away lets go of its own (`pagehide`),
  so neither is counted: with none in front the verb says the person has no console page open.
- **The setting.** **Let my sessions arrange my page**, under Display on My settings, kept per person with their pins
  (`viewPrefs.mjs`, `POST /api/my/arrange-page {"on"}`), is on by default. Off, nothing is pushed, and the verb answers
  409 `turned off Let my sessions arrange my page`.

The console logs `pageLayout: show` with `login`, `by`, `caller`, `open`, `where`, `tab`, how many `pages` it went to and
how many `shown`, `pageLayout: not shown, the person turned it off`, and `viewPrefs: arrange my page changed` with `on`.

## How sessions start

Every 30 seconds it reads the repo's issue events and new comments:

| On GitHub | What happens |
| --- | --- |
| `woodshed` label on an issue | A new session, unless one is already active for it, on `woodshed/<issue>-<id>` or the branch of the issue's last session |
| `woodshed` label on a PR | Nothing: the task would be the PR's own description, and the session would push to its branch. Comment `/woodshed <what to do>` instead |
| `/woodshed <text>` on an issue or PR with an active session | The text is typed into claude, or held until claude is at its prompt between turns (open, and not working), in the session's saved `pendingMessages` |
| `/woodshed <text>` with no active session | A new session with the text as its request. On a PR it checks out the PR |

Only people with write access can start or message a session; others are
ignored and logged. A writer whose *Sessions from GitHub* is off on People
gets a comment saying nothing started and why, and their label is taken off
(`fleet: trigger ignored, no sessions from GitHub`); what is ignored for
everyone, such as a label on a PR, gets no comment. The trigger gets a 👀 reaction, and a new session gets one
comment with its link. A new session on an issue also moves the issue's card to
In progress on every project board whose Status has that option, whoever
started it; boards without one are left alone. This and the issue's assignee
need the GitHub App's Issues write and the org's Projects write (read and
write) permissions. The first poll only records where GitHub is, so a
restart never replays old labels or comments. On a console with several projects, the same on another project's
repo starts or reaches a session on that project, from its webhook or the poll
(`webhooks: message for another project` in the console's log, and `project` on the fleet's lines that follow). The poll
reads every project's repo on that project's own token, with its own cursors (`githubProjects` in `state.json`), so a
repo added while the console runs also starts from where GitHub is then; one repo GitHub refuses is logged (`fleet: a
project's github poll failed`) and the others are still read. The console's comments on a repo (a session started, queued, resumed or failed, or a refusal) link to the console and
the session's app unless that repo's project file, read from its default branch, says `consoleLinks: false`, as a public
repo's should (`commentConsoleUrl` in `fleet.mjs`; `fleet: comment names no console address` in the log). When the file
cannot be read, the default project's comments keep their links and another project's leave them out.

Each repo has its own label and switches, on its settings page (Console settings → Repos → Settings, the **Sessions
from GitHub** card; `console/repoTriggers.mjs`): **Start sessions from the label** and **/woodshed comments** turn each
off for that repo alone, and the label's name is the repo's own, `woodshed` above being the console's
(`WOODSHED_LABEL`) for a repo never given one. GitHub matches a label whatever its case, and so does the console. A
name equal to the repo's QA label (`pullRequests.qa.label`) is refused, since the fleet tells them apart by name. They
are kept in `state.json` under `repoTriggers`, by project, and a removed repo's go with it. Both the poll and the
webhooks read them, so a change applies to the next label or comment. A label or comment a repo turns off is ignored
with nothing posted on the issue: the console logs `fleet: trigger ignored, the repo turns it off`, and the Webhook
events page lists a webhook's as ignored with the reason. Each change logs `repoTriggers: changed` with the `project`,
`key` (`label`, `labels`, `comments`), `from`, `to` and `by`. The console's comments (a refusal, a failed start) name
the repo's own label.

GitHub's webhooks reach the console within a second or two: GitHub posts to a
Lambda Function URL (`providers/aws/webhooks/index.mjs`), which checks the signature and
queues a small message, and the console long-polls the queue. The console
still takes no inbound connection. While messages keep arriving, the GitHub
poll runs only every 5 minutes, to catch a lost delivery; when the queue goes
quiet for a minute it is back to every 30 seconds. A label or comment both
paths see is handled once. A session's own `Needs a human:` comment
("Messages to the assignee") comes only through the webhook: the poll does
not look for it.

Pull requests are read the same way. A change to a pull request (closed,
pushed to, retitled, marked ready or draft, in or out of the merge queue), a
review of it, or a finished workflow run on it is a `pr` message, and the
console reads that pull request again within seconds: its chip, its wait for
the Slack post, and a kept session's retention. The webhook only says when to
look; what is shown is always read from GitHub. While pull request webhooks
arrive (any in the last half hour; CI sends many), the console reads a pull
request on its own only every 5 minutes, for a lost delivery, instead of every
minute. A pull request in its grace period after an approval, or waiting for
its QA check, is still read every minute, since those waits end on the clock.
Only a change to a pull request a session opened is kept on the Webhook events
tab, as **Read again**, with what read it. This needs the App subscribed to
**Pull request review** and **Workflow run** too; without them pull requests
are read at the full speed, as before.

At most 5 shared sessions run at once; the rest queue. A session pauses after
an hour without claude working, or stops at 8 hours in all; a stop commits and
pushes work in progress first (statusd `/checkpoint`). Those numbers, and the
retention ones below, are the defaults: the Console settings page changes them.
My Woodshed sessions take no shared slot: each person may have 3 running or
waiting, which the same page changes. On AWS, above both is the account's
Fargate vCPU quota: a start AWS has no room for goes back in the queue, saying
so (`AWS has no room for another session`), and is tried again a minute later.
On the local provider the machine's own CPU and memory are the ceiling, and
docker refuses no start for room.

The page says what the provider does, in the provider's words: its `words`
(`providers/README.md`, `console/providerWords.mjs`) reach every page in
`pageShell`'s `woodshed-provider` meta tag. A starting session's checklist
begins "Getting a machine from AWS", "Waiting for AWS to start it" and "Pulling
the session image" on AWS, and "Starting a container" and "Booting the
container" on the local provider, which has no wait for a pull of its own.
A client that is no page can read the words for a start and a wait from
`GET /api/sessions` (`providerWords`), and take the steps from the page's own
functions (`startProgress` and `waitProgress` in `public/sessionStatus.cjs`).
The command line does neither: it names the steps itself (`cli/sessions.mjs`).

A start waiting for room shows the provider's `noRoom` title and detail, then
the console's own line that it starts by itself, with nothing to do on the
person's side since room is shared by everyone (`noRoomWords` in
`public/sessionStatus.cjs`), and the launcher's reason folded under Technical detail.
When the launcher can say how the wait is going (its optional `progress`,
`providers/README.md`), the page shows its steps under them, as the start's
checklist: each step's seconds, the current one counting, a failed one with
what stopped it, and the wait's clock. The fleet reads it every couple of
seconds while the session waits (`checkWaiting`), keeps it on the session as
`waitProgress` when it changed, and drops it when the session starts.

A console that restarts (each redeploy, a crash, the box rebooting) is away for a few seconds, and sessions wait for
it: their calls to the session API that are safe to repeat (`/settings`, `/home/restore`, `/attachments`,
`/progress`, `/github-token`, and the settings pull at start) try again for about 40 s on anything but a 4xx. `/answer`
is not repeated, since it posts to Slack. On SIGTERM, which Docker sends before a redeploy's restart, the console
(`shutdown.mjs`) stops its loops and takes no new connection, lets the requests in flight answer and an egress
certificate being made finish, and exits within 7 s, inside Docker's 10: it logs `console: stopping`, then
`console: stopped`. Terminals and tunnels are cut and reconnect.

A repo's GitHub Actions workflow can also start a session, with its OIDC token and no issue: the project file's
`workflowSessions` (docs/reference.md, "A session from a GitHub Actions workflow"; `workflowRuns.mjs`). With the entry's
`issues: true`, it can also start the session of an issue it opened, as the label does.

## Session states

The rail and the Shared page group shared sessions by state, and the Shared
page has a tab for each:

| State | Container | Moves on when |
| --- | --- | --- |
| **Working** | running (or queued, starting, stopping) | claude's turn ends, or it asks something. Paused at 8 hours. *Waiting on a job* is here too: claude's turn ended on an open pull request with a background shell still waiting on something that ends (a poll loop or `sleep`, a `gh`, `curl` or `aws … wait` check, a test or build run, another session it waits on with `woodshed-session wait` or `--wait`; a dev server does not count), and it wakes itself when the shell ends |
| **Waiting for input**: *needs you*, *done*, *in review* | running | someone answers, review feedback comes in, the PR is posted to Slack, or an hour passes |
| **Waiting for input**: *paused* | stopped | it is resumed. With no pull request it is deleted 7 days after it stopped |
| **Stopped** (folded) | stopped | it is resumed. Someone pressed Stop on the console; otherwise the same as *paused*. A question from Slack goes to Ended instead |
| **Finished** | stopped | its pull request merges or closes, or it is resumed. Deleted 14 days after it stopped if its pull request stays open |
| **Merged** (or closed) | stopped | 3 days pass, or someone presses **Delete now** |
| **Ended** (folded) | stopped | it leaves the list 14 days after it was deleted, or when someone presses **Remove** in its ⋯ menu: a failed first start, a session deleted, or one that stopped before sessions were kept. A question from Slack you asked is on your Mine instead, under Stopped, with Resume until it is deleted 7 days after it stopped: a follow-up in its thread picks it up ("Questions from Slack") |

*In review* is a session done with its turn whose pull request waits for the
review and the agent suite (see Slack below). The page shows when a waiting
session pauses.

### How the rail keeps up

The console reads each session's state from its statusd (`GET /status`) and pushes what changed to every open page
(`GET /api/sessions/live`, server-sent events, `liveSessions.mjs`): the whole list as the stream opens, then each
session's changed fields within 100 ms of the console knowing them. A status read costs a session about a tenth of a
second of CPU (git and `gh`'s cached lookups), so a session is read often only while it is likely to change. When
sessions are read depends on whether a session tells the console of its own changes:

- **A session that does not** (codex, OpenCode, an image from before it, or one that has not told yet since the
  console started): one just sent something from the page (a message, an answer, an interrupt) is read 400 ms later
  and every 2 s for 30 s after (`fleet.soon`, `checkLive`), and so is every session working, which is when Done or
  Needs you comes. The rest are read at the 10 s tick, all at once, eight at a time. So its card says Working within
  about a second of a message from the page, Done or Needs you within about 2 s of the agent, and Working on a message
  typed in its TUI tab at the next tick, up to 10 s.
- **A session that does** (claude and Grok Build, whose hooks write their state): its statusd looks at the hooks'
  state file every 250 ms and calls the session API's `POST /state-changed` with its own token when the state there
  changed or a new prompt came (`session/stateAnnounce.mjs`; `hookState.mjs` keeps the last prompt's time). The console
  reads it at once, at most every 300 ms (`fleet.stateChanged`), so its card changes within half a second of the
  agent, a message typed in its TUI tab included. While it works, the console reads it only every 6 s, for what no hook
  tells of (an Esc typed in its TUI tab, Herdr's own word, a background agent ending): such a change shows within 6 s.
  While a message waits for it, or for 30 s after one was sent, it is still read every 2 s, since only a read sends
  what is held. The call says only that something changed, so the card still shows only what the console read.

The console logs `fleet: session tells of its own state changes` once for each session that does, and statusd
`statusd: the console is told of each state change`, or `state change not told to the console` with why (once per
reason; a console from before the route answers 404).

The page keeps the stream only while its tab shows: over HTTP/1 a browser allows six connections to the console for
all its tabs. A page of tiles holds one for all its tiles ("Tiling"). It polls `GET /api/sessions` every 30 s while the stream is open, and every 5 s as before when it is
not (refused by a console from before it, cut by a proxy, or reconnecting: the browser opens it again a second after
it drops). Before the opening list and each send after it, the stream's own request is signed in again, as every request is (a check that has not answered in 2 s is a no, and holds up no other stream): someone signed out or
taken off People gets nothing more and the stream ends, and so does a stream opened with no sign-in once the console
starts requiring one. Behind a hosting proxy the console cannot tell on its own that the program took someone out
while their identity header is still good, so a hosted console pushes the list only when the program gives the
`stillSignedIn` hook ("Embedding the console"); otherwise its pages poll. A stream also ends after 5 minutes and the
browser opens it again. The console's stop ends every stream. A proxy in front
must pass `text/event-stream` through unbuffered (the console sends `X-Accel-Buffering: no` for nginx); one that holds
it back leaves the page on the poll, a little later than the stream but never wrong. The browser's notifications
(`browserNotifications.js`) still read the list every 20 s from one tab of their own, which may be hidden.

Every stop of a shared session that ran keeps it (`kept` in `state.json`): its
databases (`woodshed__<id>`) stay, and statusd saves its Claude home to the
homes bucket at `_sessions/<id>/claude-home.tar.gz`, a name no GitHub login can
have: every 5 minutes while it runs, when something in it changed, and once
more at the stop. **Resume** (on its card or page, with an optional message), a
`/woodshed` comment on its issue or on the pull request it opened, or the
label added again, runs the **same** session again: the same id, page,
branch and databases, new tokens, and `claude --resume` on its conversation.
The comment's text, or the message, is typed in once claude is open. Without a
saved conversation claude starts on the session's own prompt.

A kept session is cleaned up 3 days after its pull request merged or closed
(the console reads that pull request at most every 15 minutes), 14 days after
it last stopped with its pull request still open, 7 days after it stopped with
no pull request, or at once with **Delete now**: its databases are dropped on
the next sweep and its Claude home deleted, and it moves to Ended. A home that
cannot be deleted then is tried again every 10 minutes. The deletion date
follows the Console settings page's numbers as they are now, so changing one
moves it for sessions already kept, and a resume starts the count again. A comment after that starts a new session on the same branch, as before.

A deleted shared session, and one that ended keeping nothing, stays on the
list as Deleted for 14 days after its delete (the Console settings page's
**Take a deleted session off the list after**), then leaves it. **Remove** in
its ⋯ menu takes it off at once, for everyone. Its branch and pull request stay
on GitHub. One whose Claude home is still being deleted stays until it is
gone, and a question from Slack until its thread was told it went unanswered.
My Woodshed sessions are unchanged: Needs you, Running, Idle and Stopped, and their own Resume.

## My Woodshed

**My Woodshed** (`/`) is for every member, whatever their switches on People, and has nothing to create or turn on. Until your
Claude token or Codex sign-in is saved and your databases are ready, the top of the rail's Mine view has a **setup card** and **+ New session**
opens the same card in the pane in place of the form. The card lists Choose your agent, whose **Claude** and **Codex** take you to
that box on My settings, and, once either is saved, the databases (the console starts the copy then, so it is progress; if it failed or never
started the row has an **Open My settings** button). It goes when both are done. Connect GitHub, which makes your sessions push and review as you, is on My settings and not a
step: sessions work without it. My Woodshed is the shed's launcher, inside the console. The rail
lists your own sessions, Needs you, Running, Idle and Stopped, under **+ New session**. The form starts
with **Project**, the repo the session works on. With one project it only names it; with more, it lists the projects whose repo you
can write to (`console/projectAccess.mjs`; GitHub is asked once every 10 minutes per person
and project, so a person just given write access waits up to 10 minutes for it to show), opening on your default, marked **— your default**. **Make my default** beside
another one saves it (`POST /api/my/projects/default`, kept per person in `viewPrefs`), as does
the **My default project** row on My settings, saved as it is picked; `?project=<name>` picks one for that visit.
The **Agent terminal** row beside it picks what your private sessions run claude or codex in, saved as it is picked
(`POST /api/my/terminal {"terminal": "tmux"|"herdr"}`, kept per person with the Reviews choice, `userSettings: terminal
changed` in the log): **tmux**, the default, or **Herdr**, the session image's pinned herdr-core, whose terminal the
TUI tab attaches to and your own Herdr can too (session/README.md, "What a container does"). It reaches your next
private session in the session API's `/settings` answer (`terminal`); shared sessions, reviews, QA runs and questions
are in tmux whatever it says. `woodshed session new --herdr --parent` sends `herdrParent: true` with the start (and
`session herdr <id> --parent` with the resume), for that run alone: the session runs in Herdr and waits for its agent's
terminal from the person's own (`WOODSHED_HERDR_PARENT`; session/README.md). Resume asks again, so a session on a project whose repo you can no longer write
to does not start (403). The form
asks for a prompt and, optionally, the rest below. It asks for no name: the session starts named after the prompt's
first line, and the console asks Claude Haiku for a better one on the team's Anthropic key (`console/autoName.mjs`).
The rail shows it a second or so later; if the call fails, the first line stays. Either way the console then sets the
session's `namedAt`, and a page that saw the session before it (or opens it within 30 s) shows a small **Named …
Rename** offer under its title for 10 s: a click on it keeps it open, and **Rename** turns it into a field that saves
with Enter, as the title's own rename does. `POST /api/my/sessions` still takes a `name`, which skips all of this.
- **Continue a PR or branch**: `#123` for an issue or PR, `PR #123`, or a branch name. Left empty, the session starts a
  new branch from the default branch. The field lists the project's open pull
  requests (`GET /api/pulls`, the 100 updated last, read by the console in one GraphQL call and kept a minute per
  project): typing narrows them by number, title, branch or author, ▾ or ↓ shows them all, and a pick writes `PR #123`
  and names it under the field. The console logs `console: open pull requests read` with the count, or `console: open
  pull requests not readable` with gh's error, after which the list from before is shown and says so;
- claude's model, effort and permission mode;
- files: the paperclip, a paste or a drop, up to 8 of 25 MB each and 40 MB
  together. Each goes to the console as it is picked (`POST /api/my/uploads`,
  `console/attachments.mjs`, kept on the console's disk for a day). Start moves
  them under the session, and the entrypoint fetches them from the session
  API (`POST /attachments`) into `/tmp/uploads` at each start, Resume too,
  listing their paths under the prompt as the shed does. They go with the
  session's Remove.

**Dictate**, beside Attach files, speaks the prompt with the browser's speech recognition (`shared/dictation.mjs`,
shared with the phone's message box): settled words go after what is typed, the line under the prompt shows the ones
still settling, and **Stop**, or Start, keeps them. It is hidden where the browser has none (Firefox). Chrome and Edge
send the audio to Google and Microsoft, Safari to Apple; the console sees only the text.

`/` in the prompt lists the repo's skills (`.claude/skills/*/SKILL.md`) and
commands (`.claude/commands/<folder>/<name>.md`, as `<folder>:<name>`) on its
default branch, read by the console in one GraphQL call and kept for an hour.

With no issue or PR the branch is `woodshed/<login>-<id>`, cut from the default branch.

A session started there is **private** to whoever started it. The console
records it with an `owner`, fixed for its whole life, and every route that
reaches a session answers anyone else exactly as for an id that does not
exist:
- the list and the page;
- the terminal and its websocket;
- Redis;
- the app and its sign-in;
- Review, Start and Stop app, and Stop.

GitHub triggers never reach a private session. A `/woodshed` comment on an issue
that has one starts a shared session instead, on its own branch. My Woodshed
takes none of the shared slots, and has a limit per person of its own: how
many of your sessions have a Fargate task (starting, running or stopping) at
once. At the limit, New session's button says **Start when one frees up**,
and Resume does the same: the session waits in your own line, marked
**Waiting** on the rail with its place, and the oldest in line starts as soon
as one of your tasks stops or is paused. A session in line has no task and
costs nothing, so the line has no limit; each one still runs on your Claude
plan once it starts. **Take it out of the line** stops it, and Resume puts it
back, at the end of the line.

Under Stopped, the rail has a third group, as the shed does:
- **Pull requests** lists your open pull requests on every repo you may start
  sessions on, then those waiting on your review. With more than one project,
  each row has its project's edge and name, and the rail's project filter
  applies to them too.
- **Start** on one opens New session on its repo, with it under Work on;
  **Open** or **Resume** is your session on its branch in that repo.
- The console asks GitHub's search for them at most once a minute per person,
  each repo on its own project's token. A repo that does not answer keeps its
  last rows (`console: pull requests not readable` with the `project`).

The rest of the shed's rail and shell is here too, on every session's page
(Shared's as well):
- **Pin** (the star) puts a session at the top of its group. It is yours
  alone: the console keeps it per person (`viewPrefs` in `state.json`), so it
  follows you to any browser.
- **Rename** (a click on the name in the pane bar, or the palette) changes the name
  every page shows, for everyone who can see the session.
- **Copy session ID** (a session's ⋯ menu, **Details ▾**, which also shows it, or the palette) copies the id that
  `woodshed session` and, inside a session, `woodshed-session` take, to point another session or an outside agent
  (such as one on an MCP server that runs the command line) at this one. The id gives no access by itself: whoever
  uses it still needs a sign-in that can see the session.

The terminals are the shed's too (`console/public/terminal.js`, on both the
TUI and Terminal tabs):
- **Copy out**: a drag in claude copies, as tmux sends it by OSC 52, with a
  "Copied" toast. Safari refuses a copy that comes from the socket, and says so.
- **Links**: on a phone a tap opens a URL, a wrapped one rejoined first.
- **Pictures**: a png, jpg, gif or webp path claude printed shows a thumbnail
  on hover and opens a viewer on click, with ← and → through every picture on
  screen. The console fetches it from the session's statusd (`GET /image`),
  which serves only the repo, `/tmp/uploads` and Claude's scratchpad.
- **Files**: paste or drop up to 8 files (25 MB each, 40 MB together) on a
  terminal. Each goes through the console to `/tmp/uploads` in the session,
  and its path is typed at that terminal's prompt with no Enter: by statusd in
  tmux, and by the page, as a paste on the terminal's own connection, for an agent
  in Herdr, which hc cannot type into without an Enter (statusd answers `typed:
  false`). In an agent's TUI, Ctrl+V pastes as ⌘V does (on a Mac, by reading the
  clipboard, which the browser asks for first); the Terminal tab's shell keeps ^V.
  All of it is `public/terminalPaste.cjs`, which `terminalPaste.test.mjs` drives.
  claude starts with `--add-dir /tmp/uploads`, so it reads them without asking.
- **Scrolling back** (the wheel, or a swipe on a phone) is the browser's own when
  the pane is on the main screen: claude and codex run inline, never full screen
  (`session/bin/claude`, `session/bin/codex`), and tmux leaves what scrolls off
  in the browser terminal's own scrollback (`session/tmux.conf`), so the view
  moves with no round trip. That scrollback holds what came since the terminal
  attached: past its top, tmux's copy mode takes over where it ran out, through
  statusd's `POST /scroll`, and scrolling back down to the bottom leaves it. A
  pane on the alternate screen (a full-screen program), in copy mode or split
  scrolls through tmux as before. tmux says which in the terminal's title, and
  `public/terminalScroll.cjs` reads it.
- **Find**: ⌘F on a Mac, Ctrl+Shift+F elsewhere (Ctrl+F is the pane's, a character forward), from the terminal or the
  page around it, or **find** on a phone's key bar, opens a bar over the terminal's top right. xterm paints on a
  canvas, so the browser's own find sees nothing there: the bar reads xterm's buffer (`public/terminalFind.cjs`), which
  is the screen and the browser's scrollback, case ignored and a wrapped line read as one. Every match is marked, the
  one shown in bright amber and scrolled to; Enter goes to an older one, Shift+Enter a newer one, Esc closes it. The
  marks are xterm decorations, not its selection, since the terminal page copies every selection to the clipboard, as
  ttyd's did. What scrolled
  off before this browser attached is in tmux's history alone: scroll past the top into copy mode, then `?` searches it.
- **The conversation so far**, the Chat tab's thread, for an app to show and scroll by itself, apart from the terminal:
  `GET /api/sessions/<id>/transcript?limit=<n>&since=<writtenAt>` answers what was asked, what the agent said, and a
  line for each tool it ran (marked when it failed, and with what an edit changed, as `diffs`), newest last, from the agent's own record (statusd's `GET
  /transcript`), or `{unchanged: true}` while nothing was written since the last answer. Anyone who can open the
  session may read it, while it runs, and once it has stopped, the copy it kept, with `saved: true` and `savedAt` (409
  when it kept none).

And what the shed shows about each session:
- **↻ Prepare review context**, an icon button after a running session's pull request chips while one of them is
  green (open on its own repo, every check passed, no changes requested: `greenPulls` in `public/common.js`). It opens
  the Review of each green pull request in the background, as its Review tab would, which starts that review's analysis
  and Q&A in the session (session/reviewShed/host.mjs, once per container: a review that has its analysis already keeps
  it), so it is written by the time you open it. Click it on each card you mean to review. It then reads `✓` until the
  session runs again in a new container or another pull request goes green; a review that did not start is named in a
  toast, and `↻` stays to try again.
- **The pull request's chip**, on the card and the pane bar: open, draft,
  merged or closed, `queued` in yellow while it waits in GitHub's merge queue
  (its place on hover), and otherwise one mark for what most needs a look (✗ a failing check
  or changes requested, a spinning ring while checks run, ✓ green or approved), with the
  counts on hover. While a review or QA session the console started is at work on the pull
  request (waiting in line or running: `woodshedRunsOn` in `console/sessions.mjs`), the chip
  says `review`, `QA` or `review, QA` with the ring in place of the ✓, since its checks say
  nothing of them until they report; a failing check keeps its ✗ beside the word. The hover
  card and the chip's tooltip say `Woodshed review running`. A session that opens another pull request keeps each one
  it reported (`prUrls`, oldest first, by number): the one of the branch checked out and
  those of its checkout's other branches, a git worktree's included, and those claude opened with `gh pr create` from
  another clone (statusd's `prUrls`, session/README.md). One on another repo is kept only for a private session, and only
  on a project its owner may start sessions on (`projectAccess`, as New session offers them), since the console reads
  it with that project's token (`reportableRepos` in `console/fleet.mjs`): a shared session, review, QA run or question
  keeps its own repo's alone; its chip names its repo (`woodshed-cloud #151`), and it goes where it was
  first seen, since two repos' numbers say nothing of which came first. It shows a chip for each, but a merged
  or closed one only while no newer one came after it, so the newest always
  stays. The card and pane bar show the newest two of those, a phone's bar
  the newest one, and the older fold into a `+N` chip that names each on hover;
  Details lists every one (the 20 newest are kept) with its state. The console reads every session's pull request in one
  GraphQL call a minute with its App token (`console/prChips.mjs`), a merged
  or closed one every 15 minutes.
- **CPU and memory**: the container's, from statusd's `/status`, in the pane bar's meter (`CPU 41%` while all is
  well, the whole line once one runs high), and after the status word on a phone. Amber past 70% of its memory or
  75% of its cores, red past 90% or 95%, the one over the line first.
- **Out of memory**: a session past its memory limit has a process killed by the kernel, most often the biggest: the
  agent, a dev server or a test run. statusd reports the cgroup's count of those kills (`oomKills` in `/status`'s
  `usage`, from `memory.events` or v1's `memory.oom_control`), and the console keeps one notice on the session
  (`memory`, `console/memoryNotice.mjs`): `killed` for 15 minutes after the last kill, `near` while it holds 90% of
  its limit or more, `unanswered` once a running session's statusd has not answered for a minute while its launcher
  still says it runs, and `container` on a session stopped because the launcher says its container was killed for
  memory (stop reason `out of memory`; providers/README.md, "A container killed for memory"). Each carries `said` and
  `next` in words, the last sentence the provider's way to give sessions more memory (`memoryRaise`). The rail's
  status word says `out of memory` or `not answering`, a strip under the pane bar says the rest over every tab, the
  notifications ring for it (`memory`), and the command line (`woodshed session get|list`) and other sessions
  (`woodshed-session get|list|wait|read`, `console/sessionStarts.mjs`) get the same notice. The console logs
  `fleet: a process in the session was killed for memory` with the count, `fleet: session not answering` and `fleet:
  container is gone` with `outOfMemory`; statusd logs `statusd: a process was killed for memory`.
- **Plan**: in a private session's pane bar meter, how much of your session agent's (Claude, Codex or Grok Build) plan is used,
  its fullest window's share (`Plan 68%`), amber from 70%, red from 90% and `Plan out` at 100%. Click the meter for each
  window's share and when it resets (a reset already past says so; a window with no end says neither), a tick for how much of it has gone by (left off when a Grok period names no length), how old the reading
  is, and the machine's CPU, memory and disk against their limits (on a phone, the plan under ⋯). Claude Code hands the limits only to its status
  line, after each answer: `session/statusline.sh` saves them to
  `~/.claude/woodshed-usage/claude.json` and statusd's `/status` returns them
  (`session/planUsage.mjs`; Codex uses local rollout limits from `session/codexPlanUsage.mjs`; Grok Build uses the allowance it logs in `~/.grok/logs/unified.jsonl`, `session/grokPlanUsage.mjs`, one week or month). OpenCode reports none. Readings and running counts are shared only between private sessions using the same agent. Every private session on the same agent
  shows the newest reading any of them has, a stopped one's last
  included, and a window whose reset has passed reads 0%. Claude Code reports
  the all-models week only, not claude.ai's per-model one, and leaves a window
  out at times; `/api/oauth/usage` refuses the setup token a session runs on.
- **App log**: Terminal's second view, with the end of the frontend's, the backend's and Start
  app's logs, read every 3 seconds while it is open. The shed's is a
  terminal on the app's tmux; here the dev servers run without one, and a
  third ttyd would need its own port in the security group.
- **A pull request on the rail** opens your session already on its branch
  (**Open**), resumes a stopped one there (**Resume**), or starts a new one.
- **⌘K** (or **/**) opens the command palette: jump to a session (stopped ones
  once you type), go to a page, or Tab on a session for its actions. **?** (or
  **⌘?**) lists the keys; **⌘.** hides the rail, as does the
  button beside the user menu at its foot, and a strip down the left edge
  shows it again; **⇧⌘,** goes to My settings'
  Display card: the theme (device, light or dark) and review files, kept in
  the browser, and whether a session opens on Chat or TUI, one choice for a
  desktop and one for a phone, kept for you on every device; **⇧⌘O** (or **N**) is
  New session; **G** then **M**, **E** or **S** goes to My Woodshed, shared
  sessions or My settings. On the session pages, **⌘ tapped twice** (Ctrl off a
  Mac), alone and within 0.4 s, turns on a mode for moving through the
  sessions, as Herdr's prefix and navigate mode, wherever the focus is, typing
  in Chat or in a terminal (a modifier alone sends a terminal nothing, and no
  browser or OS takes the double tap): **J** and **K** (or **↓** and **↑**) open
  the next and previous session in the rail as it is drawn, skipping folded
  zones; **1** to **4** pick the pane bar's tabs by their place and end the
  mode, the tab taking the keys; **N** opens the next session that needs you.
  The mode stays on, the toast's place saying so, until Esc (which goes no
  further, not to a terminal), a click, a toast, the double tap again, or any
  other key, which then does what it would have. Outside the mode these keys
  move nothing and keep what they did before: **N** alone is still New
  session. A tap is the key pressed and let go with nothing else pressed between,
  so ⌘K or Ctrl+C twice is never one.
  Ctrl works for ⌘ outside a terminal, and the pages
  write the keys as Ctrl on Windows and Linux. A key alone works only while
  nothing takes typing, and never inside a terminal or the Review, whose
  frame gets the ⌘ keys alone. Which key does what is
  `public/keys.cjs`, read by the sheet, the hints and the handler alike. A
  control with a key (New session, the settings list's Keyboard shortcuts)
  shows a hint with it when the pointer rests on it.
- **Install as an app**: the console serves the shed's manifest and icons
  (`woodshed/shared/pwa.mjs`) under its own name, before sign-in, since a
  browser fetches the manifest without cookies. There is no service worker,
  for the shed's reason: it would sit in front of the terminals.

**GitHub**, on My settings: **Connect GitHub** signs you in once more, and this
time the console keeps GitHub's answer. That's a GitHub App user token, and
with the App's expiring user tokens (its default), a refresh token too. It goes
in Secrets Manager at `<prefix>/users/<login>/github` (on AWS, `<prefix>` is Terraform's `name_prefix`, here and below) and never reaches a
session. A connected owner's private session then:
- gets their own token from the session API's `/github-token`, which an
  installation token answers for everyone else, so it pushes and opens pull
  requests as them, on any project. The owner's token reaches every repo the App
  is on that they can write to, and the project file's `githubAccess` decides
  how much of that the session gets (`sessionApi: github access for a private
  session` logs it): `full`, the default, has it scoped by GitHub to the console's
  repos of the project repo's owner and the permissions sessions get (logged as
  `repos`), or hands it over as it is where the console sets
  `WOODSHED_FULL_OWNER_TOKEN=1`, which then carries every permission the App was
  granted, workflows included; `repo` has it
  scoped down by GitHub to that project's repo and the permissions sessions get
  (`POST /applications/{client_id}/token/scoped`, with the App's client secret;
  `githubUser.mjs`, `scopedTokenFor`), made once
  per person and repo and kept until it nears its expiry; Disconnect revokes each
  of those at GitHub too, along with the full token. When GitHub makes none
  (no client secret, or it refuses), a `repo` session gets the project's App token,
  which reaches its repo alone: its commits are still authored as the owner (the
  git identity below), but pushed and opened as the App;
  a project file that says `githubWorkflows: write` adds `workflows: write` to the
  scoped token and to the App's (`sessionApi: github workflows for a session` logs
  it), and `githubProjects: write` adds `organization_projects: write` the same way
  (`sessionApi: github projects for a session`), either or both; each set is made
  and kept apart from the others;
- commits with their name and `<id>+<login>@users.noreply.github.com`, which
  My settings can change.

Each refresh spends the refresh token and saves the new one before the token is
used, one refresh per person at a time. A refresh GitHub refuses (the
authorization was revoked, or six months passed unused) disconnects them. Their
next push then fails with that reason rather than quietly pushing as the App.
**Disconnect** and Remove My Woodshed delete the stored token and revoke it at
GitHub. A session keeps a token for 5 minutes at most, so a running one is back
to pushing as the App within 5 minutes.

**MCP logins and Claude memory** carry over between your private sessions.
- **While it runs, and on stop:** every 5 minutes, when something in it
  changed since the last save, statusd sends the session's `~/.claude` and
  `~/.claude.json` to the session API (`POST /home`), as a gzipped tar without
  caches, and its checkpoint does once more at the stop. A session that ends
  without a stop, such as a crash, so loses 5 minutes at most. The console
  streams it into the private S3 bucket `<prefix>-homes-<account>`, up
  to 200 MB, as the session's own (`<login>/sessions/<id>/claude-home.tar.gz`).
  At the stop it also copies it inside S3 to yours
  (`<login>/claude-home.tar.gz`), which is the last of your sessions to stop.
  The saves in between are for that session's Resume after a crash: copying
  them too would swap yours between your running sessions every few minutes.
- **On start:** a new private session restores yours (`POST /home/restore`)
  before claude starts; a resumed one restores its own, or yours when it has
  none (a session stopped before sessions kept their own homes).

So you log in to an MCP once, and memory, settings and transcripts follow you,
and two sessions that stop one after the other each keep their own
conversation.

**Your Claude settings are the same in every running session**
(`session/settingsSync.mjs`): `settings.json`, `CLAUDE.md`, `keybindings.json`,
`agents/`, `commands/` and `skills/` under `~/.claude`, your MCP logins (the
`mcpOAuth` entries of `~/.claude/.credentials.json`) and your user-scope MCP
servers (the `mcpServers` entries of `~/.claude.json`); codex's `config.toml`,
`AGENTS.md`, `prompts/` and `skills/` under `~/.codex` (never `auth.json`, nor
codex's own `skills/.system`); and the plugins you installed for your whole
home. Every 20 seconds
statusd sends the session API (`POST /claude-settings`) what changed in that
session and gets back what your other sessions changed, which the console
merges item by item and keeps as `<login>/claude-settings.json` in the same
bucket. A new or resumed session applies the latest before claude starts, over
whatever its home held. Transcripts and the rest of claude's state stay each
session's own. Your computer joins the same copy with `woodshed settings`
(cli/README.md, "Settings").
- **Codex:** each session keeps the folders it trusts (`[projects."…"]` in
  `config.toml`) and any entry holding a credential (an MCP server's key) out of
  what it sends, and its own in what it writes (`shared/codexConfig.mjs`), so its
  checkout stays trusted and a key stays where it was typed. The console refuses
  a `config.toml` holding a credential, and a plugin's marketplace beyond what a
  session can add: it logs `sessionApi: shared Claude settings refused` (or
  `cliSettings: refused`) with the reason. The session's rules win over
  your `AGENTS.md`: codex reads `AGENTS.override.md` in its place, which the
  start writes as the rules followed by your `AGENTS.md`, left as it is.
  Synced changes to `AGENTS.md` reach Codex's instructions the next time the Woodshed session starts.
- **Plugins** go as their name and marketplace (`installed_plugins.json#plugins/<name@marketplace>`),
  never their files: a new session installs each its home lacks before claude
  starts (`session/syncedPlugins.mjs`), adding the marketplace first, logged as
  `Plugins from your other sessions installed`. Each is offered once, in the
  default plugins' list, so one you uninstalled or turned off in a session is
  not put back. A plugin installed for one repo alone, or from a marketplace
  that is a folder, a pinned ref or a URL with a sign-in, stays where it is.
- **When claude sees a change:** the files change on disk within 20 seconds.
  Claude Code reloads `settings.json`, keybindings, skills and agents while it
  runs; `CLAUDE.md` and the MCP servers it reads as it starts, so a running
  session gets those at its next start. Servers are never written into a
  running session's `~/.claude.json`, which claude rewrites all the time. A
  new MCP login reaches a running session's file, but claude can write the
  file again from what it holds without it: there it is best effort, and
  certain at the next start. A stop runs one last round first, so a change
  made just before it is not lost.
- **What does not spread:** an MCP login or server removed in one session
  (`/mcp` Clear authentication, `claude mcp remove`) stays removed only there,
  because a session that never saw a newer login rewrites the file without it,
  and that must not delete it everywhere. Your Claude plan login stays each
  session's own, and a file over 1 MB is not sent: your other sessions keep the
  last version that was. Forget it and Remove My Woodshed delete
  the shared copy with your homes.
- **From your computer:** `woodshed settings push` sends your laptop's items into the same copy, and `pull` writes
  the copy's into your laptop (cli/README.md, "Settings"), through `GET/POST /api/cli/settings` with the command
  line's token (`cliSettings.mjs`). A computer never sends or gets an MCP login, and never removes an item. Claude MCP server
  definitions pushed from a computer are kept in the same stored settings object in a map only the CLI can read. They
  take precedence on computers if a session has saved the same server name. The session API returns only the session's
  copy. Codex MCP server definitions from a computer stay on that computer. A model or other Codex setting pushed from
  a computer keeps the session copy's existing MCP definitions. Admin-configured MCPs reach sessions through the
  relay. The console logs `cliSettings: pushed` with the token's
  id and the counts, `cliSettings: refused` when the copy exceeds 5 MB or an MCP definition or hook has a literal header, and
  `cliSettings: refused, a removal from a computer` or
  `MCP logins from a computer` for a client other than the command line's. `--own-files` saves into your own files on My settings
  through the Repo settings routes, with their checks and log lines.

**Resume**, on a stopped private session's rail card or page, starts the same
session again, with its page, branch and options, and runs
`claude --resume <id>`. The id is the conversation statusd last saw, from the
newest transcript's name. When the restored home doesn't hold that
conversation, the session starts its original prompt again: a session that
never reached claude, or one stopped before sessions kept their own homes.
A launcher that keeps the session's machine between runs (`keptMachine`, "Embedding the console") resumes it on the image
that machine was made from, which may no longer start a branch that took a newer project file: when it says so, the page
offers **Resume on the latest image** too, which asks first, then leaves that machine, with its databases and whatever
else the session kept there, for a new one; the branch and the conversation go along as on any Resume. On a session that
failed, the page says the failure may come from that older image, and **Resume on the latest image** is its primary
action, with Resume beside it (`public/keptMachine.cjs`).
**Remove**, on a stopped private session's page, takes it off the list and
deletes the home it kept; its branch stays on GitHub. A private session someone stopped is also removed this way by itself,
by Console settings' Retention numbers, as a shared one is deleted: 3 days after its pull request merged or closed, 14
days after the stop with its pull request still open (one on another repo than its project's counts as open), and 7
days after the stop with none. One that paused by itself (idle, its lifetime, a failed start) is kept: nobody said they
were done with it, and pressing Stop on it starts its count then. A Resume starts the count again from the next stop,
and one resumed after its pull request merged counts the merge's days from that stop. An orchestrator is never removed
this way (its schedule stops it with its owner's name), nor one made shared while its shared session has not run: one
that never runs gives the conversation back, and a session that was paused is paused again.
The console logs `fleet: stopped private session removed` with why. Each kept home holds up to a whole `~/.claude`, so
one person's hundreds of stopped sessions, kept until they pressed Remove, could fill the console's disk. **Forget it** on My
settings and Remove My Woodshed delete your kept home and every one of your
sessions' own (everything under `<login>/sessions/`), so no Resume brings back
what was forgotten. Forget it is refused while one of your sessions runs, since
that session would save its home again within 5 minutes; Remove My Woodshed
stops them first.

Paused sessions are capped. A private session that paused by itself (idle, at its lifetime, a start that failed: no
one pressed Stop) keeps its saved home until its owner removes it. At Console settings' **Paused My Woodshed sessions
per person** (Retention, 20 by default), New session shows them in place of the form, newest first, each with
**Remove**, and **Remove all** (each removal with `{"onlyPaused": true}`, so one resumed meanwhile in another tab is
refused rather than stopped), and a start from anywhere else is refused with 409 `you have N paused sessions, and this
console keeps M: remove some on New session first` (`fleet: private session refused, at the paused limit`). An
orchestrator's start and a hand-off's new session are not held back. `GET /api/my`'s `paused` is `{count, limit,
sessions}`, the sessions listed only at the cap.

**Hand off…**, in a running private session's ⋯ menu (or `woodshed session handoff <id> --agent <agent>`), carries
its work on with another agent: any of Claude Code, Codex, Grok Build and OpenCode to any other (`shared/agents.cjs`), or a
fresh run of the same one
(`console/handoff.mjs`; `POST /api/my/sessions/<id>/handoff`). Each agent keeps its conversation in a format of its own
that no other reads, so what goes across is agent-neutral:
- the branch: the session stops, which commits and pushes its work as any stop does, and a new private session of yours
  starts on that branch with the agent and model picked, under the same name, and the loosest permission mode of the new
  agent that lets it do no more unasked than the old one could, as a session started from another gets
  (`modeForStartedSession`). Grok Build and OpenCode start on their own default model. Unlike an ordinary Stop, it stops only once the push went through: a push
  refused (the branch moved on remotely) leaves it running, its work committed in its checkout and statusd sending again
  (`POST /checkpoint {"keepRunningOnFailure": true}`, which turns its sends, home saves and shared settings sync back
  on), and nothing is handed off. A Stop pressed while that push is under way is held, and carried out if the push fails
  (`fleet: stop asked during a hand-off, held until its push is done`);
- the conversation, unless the dialog's switch (`--no-conversation`) leaves it behind: the console reads it first, from
  statusd's `GET /transcript` as the Chat tab does (what was asked, said and run; tool output left out, long messages
  cut, at most 2 MB with the oldest entries left out first), and attaches it to the new session as `handoff.md`, which the
  entrypoint fetches into `/tmp/uploads` as any attachment;
- your note, if you write one (at most 4000 characters), first in the new session's prompt, which then says where the
  work came from and to read the file and the branch's `git log`.

Every check a start makes (the agent's sign-in, Codex's catalog, your databases, write access to the repo, and the
branch, which may be the default branch if the agent checked it out) is made before the session stops, so a refusal
leaves it running. A session that has seen production data is never handed off (nothing it holds goes anywhere that
outlives it), and a hand-off and a lockdown never overlap: one whose lockdown is under way is refused, a production call
made while it is handed off is refused (`fleet.taint`, so the relay answers 503), and the taint is read again before
the file is written. Only a running session can be handed off: its conversation is read from it. The
old session stays on the list, stopped, its card saying `handed off to Codex`, and Resume reopens it as ever; the
records keep `handedOffTo` and `handedOffFrom`. The console logs `fleet: session handed off` with both ids, the agents,
`conversation`, how many `entries` went and whether there was a `note`; `fleet: hand-off refused, the conversation not
read` when statusd did not answer (nothing stopped), and `fleet: checkpoint failed, the session keeps running` when its push was refused (statusd
logs `statusd: checkpoint failed, the session runs on`), and `fleet: hand-off stopped the session, the new one did not
start` with why, which the page says too. An agent added to the console's `AGENTS` (`sessions.mjs`) can be handed off
to and from with its product name in `handoff.mjs`'s `AGENT_NAMES`.

**Make shared…**, in a private Claude Code session's ⋯ menu, turns its work over to the team: a new shared session
starts on its branch with its conversation, assigned to you, and everyone on the console sees it and can take it or be
handed it with Assign, as any shared session (issue #553; `fleet.makeShared`, `POST /api/my/sessions/<id>/make-shared`
with `{"confirm": true, "title": "…"}`). It goes one way: there is no "make private".
- The private session is never turned shared itself: its `owner` also decides whose Claude plan, sign-ins and databases it
  runs on, and anyone who opens a shared session gets its terminal. It stops instead (a running one saves its home, then
  commits and pushes, and goes no further when the push is refused, as Hand off's stop; a home that was not saved at
  that stop, which leaves an older periodic one, shares nothing: `homeSaved` from statusd's checkpoint), keeps its own home, and from
  then on says where it went (`sharedAs`; its card says `made shared`, its page links to the shared one, Resume is
  refused). The shared session says where it came from on Details (`sharedFrom`).
- The conversation that moves is the one open as its home was saved: statusd's checkpoint names it (`claudeSession`),
  and the console keeps it with the stop (`stopConversation`), never its last status read, which a `/clear` since makes an
  earlier, private conversation of its own. A stopped session whose stop named none (a crash, an image from before) is
  refused until it is resumed and stopped again (`fleet: not made shared, its last stop did not say which conversation it
  saved`).
- Only the conversation moves. Its saved home is the owner's whole `~/.claude` (their Claude login and MCP sign-ins in
  `.credentials.json`, `~/.claude.json`, memory, settings, every other conversation), so it is never copied: the console
  reads it entry by entry (`homeSeed.mjs`, no tar program) and writes the shared session's home (`_sessions/<id>`) with
  one file, the transcript `.claude/projects/<checkout's folder>/<claudeSession>.jsonl`, as a regular file (a link of
  that name is left out) that reads as that conversation's (`isTranscriptOf`: lines of JSON, its `sessionId` on them,
  since a hard link stored under that name holds another file's bytes; a home with two copies is refused). The private
  session's saved Chat (`conversation.json`) is not copied: it names no conversation, and after a `/clear` it can be an
  earlier one's. The shared session's Chat is read from the transcript once it runs. A seeded home whose session never
  joined the list is deleted. The shared session reopens it
  with `--resume` (`RESUME_SESSION`), as a resumed shared session does.
- It is a console start by the person signed in (`trigger: 'console'`, `signedIn`), so it runs on the team's key unless
  they turned on their own Claude for shared sessions on My settings. It keeps the private session's model and effort,
  and runs in auto mode as every shared session does. Its prompt is never the private session's, which may be an earlier
  conversation's (before a `/clear`) and would be on the list every member reads: it is `SHARED_FALLBACK_PROMPT`, used only
  when the conversation cannot be reopened. Its name is the one the owner confirms in the dialog (`title`, required by
  the route): a private session started with no name is named after its first prompt's first line, which may be an
  earlier conversation's. With none given, the fleet names it `SHARED_FALLBACK_TITLE`. A session started on a pull request goes on on it (`PR`) while
  it is still on the pull request's head, and on its branch (`BRANCH`) once its agent moved to another. Assigned to them when People lets them be assigned, unassigned
  otherwise (`fleet: shared session starts unassigned, its owner cannot be assigned`).
- Nothing else moves: the private session's databases, its app and its app shares stay behind, and the shared session
  starts its own.
- The conversation is the shared session's only once it has run (`sharedRan`, set when it first runs). One that ends
  without ever running (stopped while it waited in line, a launcher or database error) gives it back: the private
  session's `sharedAs` is cleared, so its Resume works again and it can be made shared again, its card says `its shared
  session did not start`, and the seeded home is deleted (`fleet: shared session never ran, the conversation is the
  private session's again`). One that would have no Claude at all (no team key, and the owner's "Also use it for shared
  sessions I start" off) is refused before anything stops (`fleet: not made shared, no Claude to run the shared session
  on`).
- Refused, with nothing stopped: someone else's session, one that has seen production data or whose lockdown is under way
  (and a lockdown is refused while one is being made shared), a question from Slack, an orchestrator, an agent other than
  Claude Code (each keeps its conversation differently), one with no branch or no conversation yet, one starting or
  stopping, a branch another shared session works on or is kept on for its Resume, a console that keeps no Claude homes, and a person
  who cannot open shared sessions (Sessions from GitHub off on People) or start sessions on the repo. A second Make
  shared, at once or later, makes no second session (`it is being made shared already`, `it was made shared already`).
- The dialog says the whole conversation becomes visible to every member, including what the owner's own tools and MCP
  sign-ins returned in it, and that the session stops; the page then opens the shared session.

The console logs `fleet: making a session shared` with its status and branch, `fleet: session to share stopped, its work
pushed and its home saved`, `fleet: conversation read for the shared session` with the files kept and how many entries were `leftOut`,
`fleet: shared session's Claude home written`, then `fleet: session created` and `fleet: session made shared` with both
ids and the assignee. A refusal after the stop says why and leaves the private session stopped, with its work pushed,
for Resume: `fleet: not made shared, no Claude home saved`, `its Claude home was not saved at the stop`, `its Claude home not read`, `the conversation is not in its
Claude home` or `the shared session did not start`. The server logs `console: make shared refused, the person sees no
shared sessions` and `project not open to the person`.

**Repo settings**, on My settings, hold your own values for each repo's env files, your own instructions and your own
files ("Your files" below), for your private sessions on that repo ("Repo settings" below says how they are kept and
handed out):
- The repos you can write to are rows (New session's check), each read once it is opened; inside, a switch shows its
  Instructions, Env files or Your files. `?repo=<project>` opens one and `&file=<key>` one of its env files. A repo you cannot write to is not listed, and its routes answer 403.
- Each env file shows its layers as a session writes them: the repo's `defaults`, this installation's values (read only,
  behind **Show**, since reading them is logged), **Your values**, and what the session sets itself, then a table of
  which wins each key, with a **Yours** column. Then the repo's rules, the installation's instructions and yours.
- Saving keeps yours at `<prefix>/users/<login>/repos/<project>/env/<key>` (and `…/instructions`). **Clear mine**, or
  saving nothing, deletes them. A shared session never gets them.
- The entrypoint still writes the session's own lines last (the databases, Redis, ports and URLs, listed on the page),
  so those always win. A running session keeps the files it started with.

**tmux and dotfiles.** **tmux**, on My settings, adds your own lines to `~/.tmux.conf`, after the session image's
`tmux.conf`, so a setting in both uses yours. Saving keeps them at `<prefix>/users/<login>/tmux-conf`; **Clear mine**, or
saving nothing, deletes them. `/api/my/files/tmux-conf` is its route; your own lines for the env files are Repo settings,
above. **git**, **readline** and **Shell aliases** do the same for `~/.gitconfig`, `~/.inputrc` and `~/.bash_aliases`
(`gitconfig`, `inputrc`, `bash-aliases`), written after what the session sets in your private sessions only, and hold
less than those files can (`shared/dotfiles.mjs`): git's aliases, colors and how diff, merge, pull, push and rebase
behave, never `[user]`, `[credential]`, `[url]` or `[include]`, since a session commits as you and signs in to GitHub
by itself; readline's lines; and `alias` lines alone, never an export or a command. Anything holding a credential is
refused, saying which line and why (`userSettings: file refused` in the log, with the key). `woodshed settings push`
fills them from your computer's files (cli/README.md, "Settings").

**Your files**, in each repo's tab on Repo settings, are whole files of your own for that repo, by their path in it (an
`app/.env.production` that your MCP servers read, a tool's local config), which every private session of yours on that
repo writes into its checkout at start. Another repo's sessions never get them, so one path can hold a different text
for each repo:
- A repo's are one secret, `<prefix>/users/<login>/repos/<project>/files` (JSON, path to text; 20 files at most, and the
  secret store's `maxValueBytes` for the JSON: 64 KB in AWS, 1 MB in the local provider, 64 KB for a store that declares
  none; the panel shows it). `state.json` keeps only each path and when it was saved
  (`people.<login>.repos.<project>.files`). `GET`/`POST /api/my/repos/<project>/files` read and save them, refused (403)
  for a repo you cannot write to, as the rest of Repo settings is.
- A path is checked as it is saved and again in the session (`shared/ownFiles.mjs`): inside the repo, no `..`, not
  under `.git`, and not one of that repo's env files (from its project file on the default branch: a save waits until it
  can be read), which take your values instead.
- The session writes a file only where git ignores it and does not track it, mode 600, so it cannot reach a commit
  (`session/ownFiles.mjs`). Its log says `Own files written`, or a `WARNING` with each file skipped and why.
- The console logs `repoSettings: own file saved` or `removed` with the project and path, and `sessionApi: settings
  handed out` names them under `wholeFiles`. Taking the repo off the console, or Remove My Woodshed, deletes them.
- A running session keeps the files it started with; an edit made in a session is not saved back.
- Before they were per repo, all of a person's files were one secret for every repo, `<prefix>/users/<login>/own-files`
  (`people.<login>.ownFiles`). At each start the console moves those into the default project's, beside any the person
  already keeps there, which win for a path in both (`repoSettings: own files moved to the default project`, with the
  paths `added` and `kept`, and `leftOut` when the two together would be over the limit, which keeps theirs alone), then
  deletes the old secret; one that fails (`own files not moved`) is tried again at the next start and reaches no
  session meanwhile. `/api/my/own-files` still answers a page opened before, on the default project's.

**Session timeouts**, on My settings, override the console's *Pause a session
waiting for input after* (0.25 to 24 hours) and *Stop a working session after*
(1 to 24 hours) for your own My Woodshed sessions, in the same ranges as Console
settings. An empty box is the console's number; shared sessions always use the
console's. The numbers are kept in `state.json` under the person (`people.<login>.limits`),
apply to running sessions on the next tick, and log `userSettings: own session limits
changed`.

**Remove My Woodshed**, at the bottom of My settings, asks you to type your
login. It then:
- deletes your saved settings, files, GitHub connection and Claude home;
- stops each of your private sessions (pushing its work first, as any stop does);
- takes them all off the list.

Branches and pull requests stay on GitHub, and shared sessions you started stay
on Shared.

**My settings** (`/settings`, in the avatar menu) is groups of rows (Sign-ins, Sessions, Kept for you, Repos and
files, Display): each row says a setting's name, what it is now and its status word, and opens in place on its form.
Several may be open at once, and a link or the settings search that names one opens it. It holds your Claude token: make
it with `claude setup-token` on your laptop. The console keeps it in Secrets
Manager at `<prefix>/users/<login>/claude-token`, makes that secret itself,
and never shows it again. `state.json` notes only when it was saved.
The setup card, and New session, wait until a Claude token or a Codex sign-in is saved: either
is enough, and a Claude session still needs the Claude token. Your private sessions get it
at start, for claude alone: the entrypoint keeps it in
`~/.config/woodshed/claude-token`, outside the Claude home it saves, and
`session/bin/claude` hands it to claude as `CLAUDE_CODE_OAUTH_TOKEN`. claude
then calls Anthropic directly, which the Artifact tool needs: it calls
`api.anthropic.com` itself whatever `ANTHROPIC_BASE_URL` says, so behind the
proxy it is refused with `Invalid bearer token`. Only you can open a private
session, and the token spends only your plan, but it is in the session: a
command run there can read the file, so treat a token you suspect leaked as
you would any other, and save a new one. Saving a new token or removing it
reaches running sessions only at their next start.

New session opens on **Codex** for someone with a Codex sign-in saved and no Claude token, and on Claude otherwise,
until they pick an agent. Its **Agent** is a card per agent (`createAgentCards` in `public/launcher.js`), each saying what
it runs on; only the agents set up to run can be picked (`agents` in `GET /api/my`): Claude with a Claude token saved,
Codex with a Codex sign-in saved or the team's `openai-api-key`. The others stay shown, disabled, with a link to their
box on My settings, and a Codex start with neither is refused (409). Each card says, in one line, the model, effort and
permissions that agent would start with; the picked one's menus are a panel under the cards, and each agent keeps its own
while the page is open, so the next session started from it offers them again.
The Model and Effort menus' **default** says what it is, and so does each card, as of the page's last look at `GET
/api/my` (`agentDefaults`, from `savedChoices` in `claudeSettings.mjs` over the person's shared copy, which a new
session starts from; `claudeSettings.peek` reads it without bumping its version). For Claude Code it is the `model`
and `effortLevel` in `~/.claude/settings.json`, which `/model` in any private session writes: `opus (your last pick)`
in the menu, `opus (saved)` on the card. With none saved, Claude Code picks Opus or Sonnet by the plan (and switches of
Anthropic's), which the console cannot see, so the menu says `plan default (Opus or Sonnet)` and the card `plan
default`, never a model as if it were certain. For Codex it is `model` and `model_reasoning_effort` in
`~/.codex/config.toml` (its `profile`'s own first; a profile written as an inline table shows `default`); with none, `default`, codex's own pick. A repo's own
`.claude/settings.json` naming a model still wins in the session. Grok Build and OpenCode keep their model in nothing a
session carries (`agentDefaults` has `null` for them), so theirs is `default`, the agent's own pick; once their
settings are carried between sessions, `savedChoices` should read their saved model and effort too. A copy that does
not read (`read: false`, and the console logs `console: shared Claude settings not read for New session`) or names
something that is not a plain model or effort name shows plain `default` too. Its Codex **Model** and **Effort** menus are OpenAI's catalog, the one codex itself reads
(`codexModels.mjs`): `GET https://chatgpt.com/backend-api/codex/models?client_version=<codex's version>`, asked with
your own Codex sign-in, or the team's OpenAI key with none, kept 10 minutes. A model OpenAI ships shows the day it
ships, and a start is refused with a model or effort the list does not offer. The console never refreshes a ChatGPT
sign-in, since that rotates the refresh token your sessions hold. With its saved access token run out (your login may
still work; only the console's copy is out of date), the team's OpenAI key reads the list when there is one, and a line
under the menus says it is the team's. With no team key, or OpenAI not answering, the menus are your last list read,
or else codex's built-in list (`BUILT_IN`, from `codex debug models
--bundled` of the image's codex), and a line under them says so. `CODEX_CLIENT_VERSION` follows the image's
`CODEX_VERSION`, which `codexModels.test.mjs` checks; refresh `BUILT_IN` with it.

**Grok Build** and **OpenCode** have Agent cards too (`shared/agents.cjs`), each only for someone whose own sign-in
for it is saved on My settings: they run on nothing else, since the console holds no team key or proxy for them. The
sign-in is `users/<login>/grok-auth` (an xAI key, `xai-…`, or `~/.grok/auth.json` from `grok login`) or `opencode-auth`
(`~/.local/share/opencode/auth.json` from `opencode auth login`), saved with `POST /api/my/agent-auth/<agent>` and
removed with `…/remove`. The save also takes the command line's token, for `woodshed setup` and `woodshed sign-in push`,
which send the file from the person's computer after checking it there (cli/README.md, setup's step 4): as the token's
own person only, through the same `setAgentAuth`, and answered with `{agent, set, savedAt}`, never the page's view. A
first save from the command line leaves that agent's reviews switch off until they turn it on; My settings' Save turns
it on, and replacing a sign-in already saved leaves the switch as it is. It is
handed to that person's private sessions of that agent alone (`/settings`'s `agentAuth`), never to a shared session, a
question, QA or a review, and a resume needs it saved as a start does. A review of the person's own pull request may
still run them on it, through the console, which never hands it over ("Who reviews", below). Their logins rotate their
refresh token at each use, so a session sends the refreshed one back at stop
(`POST /agent-auth`, with the digest of the sign-in it was given), kept only while the saved one is still that sign-in (not a
key or login saved since, nor another session's refresh) and does not run out before it. Their **Model** is a name their
own `--model` takes, blank for the agent's default (OpenCode's is `provider/model`); **Effort** and **Permissions**
offer what each one's command line has (`efforts` and `permissionModes` in the registry). None of them gets the
console's MCP servers yet, and Grok Build runs none of a repo's own either (`session/grokRequirements.toml`).

**Antigravity CLI** (`agy`, Google's terminal agent) runs in a private session on either of two credentials, so its Agent
card is offered with one of them (`/api/my`'s `agents.antigravity`):

- **The team's `gemini-api-key`** (Secrets page, group session; read from the secret store alone, never from the session env file the fleet copies into every launch), through the console's Gemini proxy
  (`geminiProxy.mjs`, `/gemini/…` on the session API), as Codex runs on `openai-api-key`. The session holds only its
  `SESSION_TOKEN`, as the API key `agy` sends in `x-goog-api-key`, and `GOOGLE_GEMINI_BASE_URL` points it at the console;
  the proxy swaps in the team key. Only an Antigravity session may use it (one started on it, or a private one whose
  owner started an Antigravity agent beside its own: `fleet.allowAgent`, as Codex's), and only what a model turn needs
  passes, each path with its one method (`POST /v1beta/models/<model>:streamGenerateContent`, `generateContent` and
  `countTokens`, and the model list): never the Files API, cached contents, tuned models or batches, or a key in the
  query. Every call is read first, as JSON, and one that names something stored under the team's key (a `fileData` part,
  a `cachedContent`, a file search store) is refused, since a model call that names one by its resource name would read it
  under the team's project whoever stored it. A session that has seen production data is locked down for good (`fleet.isLocked`
  stays true once it is tainted), and the proxy then refuses every Gemini call it makes with a 403 (`refused, not an
  Antigravity session`): an Antigravity session cannot go on after its first relayed production call, and an Antigravity agent
  beside another is stopped by the lockdown. That 403 is expected, not a fault. The check of a tainted session's calls for what
  asks Google to reach out (grounding with Google Search, the URL context tool, as the Anthropic proxy refuses Anthropic's) stays as
  a second guard, for a console whose `isLocked` is not the fleet's. A lockdown cuts a call from the moment it is authorized, a body still arriving
  included (`geminiProxy: calls cut at the lockdown`), and each call's access and lock state are asked again with the whole
  call in hand, just before it goes: nothing of a call that was on its way when the lockdown began reaches Google. The bodies held at once are bounded for the whole console (256 MiB, `MAX_INFLIGHT_BYTES`; 64 MiB for one call): past it a call gets a 503 with `Retry-After`, which agy retries, and what a call held is given back whatever ends it.
- **The owner's own Google login**, their Antigravity plan (Free, Pro or Ultra), saved on My settings as
  `users/<login>/antigravity-auth` and handed to their private sessions in `/settings`'s `agentAuth` when they saved one.
  It is agy's own file, `~/.gemini/antigravity-cli/antigravity-oauth-token` (a laptop writes it only after `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true agy`;
  otherwise agy keeps the login in the operating system's keyring, so `woodshed setup` and `sign-in push` do not offer it), checked on
  save for a `token.refresh_token`. agy refreshes the access token itself and rewrites the file with the same refresh token, so
  nothing is sent back at stop and `/agent-auth` refuses it (`rotates: false`): the saved copy keeps working until Google
  revokes the login.
  That is the one agent whose `signIn` is `optional` in the registry: with none saved the `/settings` answer has no
  `agentAuth` and the session runs on the team key instead of being refused, as Grok Build and OpenCode are. A start
  needs one or the other (`save your Antigravity sign-in on My settings first: the console has no Gemini key`).

The first successful `/settings` answer of a run stands for every personal credential (`fleet.rememberCredentials`, cleared by a Resume): a run is handed later only the Claude token, Codex sign-in and Antigravity login that first answer handed out, so one the owner saves after, which the repo's code in the container could ask for with the session's token, never reaches it (`sessionApi: a <agent|codex|claude> sign-in saved since is not handed out, this run started without it`). An answer that failed (its databases still being copied) decides nothing. And once startup code of the repo's runs in the session (an Antigravity CLI on a checkout that ships hooks, MCP servers or plugins; statusd says it as `startupCodeRuns`, which the console keeps on the session record for the run), the console sends no personal sign-in of the owner's into it: before an extra Claude, Codex or Antigravity agent would carry one, the console asks the session's statusd now (`fleet.readStartupCode`, not the last poll), and refuses with a 409 saying why, or a 502 when it could not ask, before anything is sent, so it never reaches statusd, where that code could watch it arrive. A team-key agent carries none and starts.

An extra Antigravity agent (**+ Another agent**) is started with the owner's login in the start itself
(`antigravityAuth`), or on the team key, which the console allows only once the agent started, and not once the session
has seen production data. Antigravity reviews pull requests only on the team key, in a review session (see Reviews, below), and gets none of the console's
MCP servers. Its **Model** is a name its own `--model` takes (`agy models` lists them); **Effort** is its `--effort`.
The console logs `geminiProxy: team key read`, `first call on the team key`, `refused, not an Antigravity session`,
`refused a path Antigravity does not need`, `refused, a call named something stored under the team key`,
`refused, a call the console cannot read`, `no team key saved` (503 to the session) and, for a tainted session,
`refused, a tainted session asked Google to reach out`.

Grok Build's **Model** is a menu when the console could read its models on your own Grok sign-in (`grokModels.mjs`,
`GET /api/my/grok-models`), as Codex's is: a login (`~/.grok/auth.json`) asks `GET
https://cli-chat-proxy.grok.com/v1/models` with its access token, and an xAI key `GET https://api.x.ai/v1/models`, whose
image and video models a session cannot use and are left out. The list is kept 10 minutes, tried again a minute after a
failure, and forgotten when you save or remove the sign-in. **Effort** is then the picked model's efforts, its default
marked, kept to the registry's. Unlike Codex's, a Grok login the console finds ended (or ending within 10 minutes) is refreshed first
(`grokLogin.mjs`, below); one that still could not be is not sent, and gives your last list read or none. With none (no sign-in, an expired login, xAI not answering) the
Model is the box to type in again, and a line under the menus says why. A start is checked against the registry's shape
alone, never the list, so a model typed while the list cannot be read still starts.

Under the token, the switch **Also use it for shared sessions I start** (on
by default, and only with a token saved) runs the shared sessions you start,
with the label, a `/woodshed` comment or from the console while signed in, on
your plan too. A start from the console's API on a console with no sign-in
takes the starter's name from the request, so it always runs on the team key.
It runs the questions you ask the bot in Slack on your plan too, once your
Slack is linked on People ("Questions from Slack").
An admin may turn it on or off for you from People (below): it is then the
latest change, and yours on My settings wins over it. The switch then says who
set it and when (`Turned on by @mia on Dec 3`), and the log has
`userSettings: own token for shared sessions` with `by`.
The console decides at each start and resume, from whoever started the session,
so a resume by someone else or one for review feedback stays on the starter's
plan, and a switch turned off applies from the next launch. It records the
login as the session's `plan`, which the Shared page, the rail, the session's
**Details ▾** and the start comment show (`◆ Mona Octocat's Claude`, the start comment
with `@login`, or `Team key`). The
session API's `/settings` answer tells that session its `plan`, and the
entrypoint has claude go through the proxy on it. It asks whether or not the
console makes the session databases (a console with no db-admin, or a project
with no Postgres or Mongo, answers `{plan}` alone, and a 404 on the team key). The token never reaches a
shared session: anyone signed in who opens it can type into it, and spends
that person's plan while it runs, but cannot take the token away. So the
Artifact tool does not work there, nor on the team key.

A shared session, QA run or question from Slack that would run on the team key
when none is set does not start: claude would only stop at its first call, in a
terminal nobody may be watching. It fails at once (`fleet: session not started,
no Claude to run on` with `why`: `no-token`, `switched-off`, `token-unread`,
`not-vouched` or `slack`, and for a question, which runs on its asker's Claude
("Questions from Slack"), `asker-unlinked`, `asker-unconfirmed`, `asker-refused`, `asker-no-token` or
`asker-switched-off`). The session's card says why and how to fix it: the
starter saves their Claude token on My settings, or turns the switch on, or
starts it again once their token can be read, an admin links an asker's Slack
on People, or an admin sets
`anthropic-api-key` on Secrets & webhooks. Everywhere others read, the reason
stays on the console, since it names the starter's own settings: the comment on
its issue or pull request, a QA run's comment and a held approval QA released
say only that it had no Claude to run on, with a link to the session's page. A
question's Slack thread, which the whole channel reads, gets every fix and the
session's link, but never whose link or which setting is missing, and no
"Looking into it" first. A refused start moves no issue to In progress and assigns no one on
GitHub, and a refused QA run is logged as `fleet: QA not started, no Claude to
run on`. A team key the secret store would not read counts as set, and the start
goes on.
Reviews are not refused: Claude Code is left out of a review when nothing can
run it (reviewAgents.mjs), and the others review.

**The Anthropic proxy** (`console/anthropicProxy.mjs`, at `/anthropic/` on the
session API's port) is how claude in every shared session reaches Anthropic,
so no shared session holds the team key or anyone's Claude token. A private
session from an image before its own token still uses it. `session/bin/claude`,
ahead of the real claude on the session's `PATH`, points `ANTHROPIC_BASE_URL`
at it and hands claude the session's own `SESSION_TOKEN` as its credential,
for claude alone: the entrypoint exports none of it, and `CLAUDE_ENV_FILE`
takes it away again from every command claude runs. The repo's app is left
to its own env files, however it was started, and calls Anthropic itself on
whatever key they hold: the env file secret's, or the owner's own line. A call with the
session token in
`x-api-key` goes on the team key, which the console reads from
`<prefix>/anthropic-api-key` and keeps 5 minutes; a call with it as a
bearer, which is what claude sends when it has it as
`CLAUDE_CODE_OAUTH_TOKEN`, goes on the session's plan: a shared one's `plan`,
or an older private session's owner's. Copied out of a terminal, the session token
is worth nothing: only session tasks reach that port, and only while the
session is active. claude keeps its plan behaviour behind the proxy, except
that it fetches no managed settings or organization policy with a custom base
URL (`/status` says so). The docker launcher's sessions, which get the team key
in their env file, use it directly.

### Posting my sessions' PRs to Slack as me

My settings → Sessions → "Post my sessions' PRs to Slack". Turning it On connects Slack from the page
(`slackMcpLogin.mjs`): `POST /api/my/slack-post/connect` makes Slack's Allow page for the person (the Slack plugin's own
public client, PKCE, redirect `http://localhost:3118/callback`, scope `chat:write` only), and since Slack sends the browser
to an address that only a computer running claude answers, the person pastes the address it landed on (`/complete`). The
console trades its code for a sign-in and keeps it in its own secret store (`users/<login>/slack-mcp`), renewing it when it
runs out (it is a rotating `xoxe-` token). **It never goes into a session, a Claude home or the shared Claude settings, and
no session posts.** When a My Woodshed session's pull request passes its review and suites and its owner has posting On, the
console posts it itself (`prAnnouncer.mjs`, `postForOwner`) with the owner's token on `chat.postMessage`, to the bot's
channel choice (the project's own, else Console settings'): only `PR title #number`, the number linked, with no merge risk,
no decision brief in a thread and no one tagged, since the owner follows their own pull request. So it waits for no QA check, writes nothing on
GitHub, and is posted once per pull request (`slackOwnerPosted` in the state file, kept before
anything is sent, so a crash or a resume can lose a post but never make a second one, and also in the process's memory, so a reload's new copy does not post what an old copy whose save was dropped already posted; a post Slack refuses outright is taken
back and tried again with the next commit that passes). A sign-in that cannot be used, or an owner who is not in the channel
(`not_in_channel`), posts nothing and logs why. Turning the switch Off disconnects: it revokes the access and refresh token
at Slack (`auth.revoke`; the row says when Slack did not confirm) and deletes the secret. A sign-in that cannot be renewed
shows **Reconnect Slack**, and a store that cannot be read is logged, not taken for a sign-in that ended. The row's one status
line names each destination for the projects the person may use (`posts to #channel`, or `#a for project-a, #b for
project-b`). With a channel set, connecting leaves posting Off, so turning it On is agreeing to what the line shows; with
none, connecting turns it On, since nothing posts. Off, also when already selected, disconnects. A console that others reach
with no sign-in (the dev console's app, which Open app and app shares reach) sets `WOODSHED_SLACK_SIGN_IN_REFUSED` to a
reason: connecting still opens Slack's page, but the pasted address is refused and no sign-in is kept. Where the console has
no secret store, the row cannot connect.

### The orchestrator

A person's orchestrator is one private session of theirs that follows their other sessions, tells them only what needs
them, and does what they ask (`console/orchestrator.mjs`). It is off until they turn it on in My settings' **Home
orchestrator** group (`GET` and `POST /api/my/orchestrator`), which keeps it with the rest of their record in
`state.json`, never a secret: on or off, **When it runs** (`hours` or `needed`), the days, From, To and a time zone (the
browser's until one is picked), **Outside those hours** (`wake` or `off`) and **Answering your sessions** (`draft` or
`send`).

- It is an ordinary private session marked `orchestrator`: its conversation kept across stops, Chat, Resume and hand-off
  as any. It starts with New session's own checks (a Claude token, databases), on the person's default project, named
  **Orchestrator**, on claude. It needs no repo work, and a session always has a checkout, so it gets the lightest one: a
  task branch of its own that it never pushes (statusd's stop pushes nothing for it, as for a question or QA), so
  nothing of it reaches GitHub. One per person: `startPrivate` refuses a second, and the schedule resumes the one there is.
- Its rules are `session/orchestrator.md` (`WOODSHED_ORCHESTRATOR=1`): it follows the person's sessions with
  `woodshed-session` (`list --all`, `read`, `wait`), speaks only when something needs them, drafts answers for them to
  send, starts sessions for work, and changes no file itself.
- It never holds production data: the fleet gives it no production MCP server, and `taint` refuses it. A question that
  needs production is a session of its own, and `read` of a tainted session is refused as for any.
- It takes no place in its person's line (`activePrivateCount`) and waits on none (`sessionsToStart`).
- **On Home.** Its conversation is Home's left column: its own Chat (`public/chat.js`), so what is sent there goes to
  it as from its page, and its status (`now`) is the word on Home's head, read again when its session moves on the list.
  Home lists it nowhere else: it is no row of the panel and has no mark of what moved. The marks among its messages are
  the page's: nothing of them reaches it, so a move never wakes it. It has no card on the rail either, on
  Mine or Everyone, nor a place in their counts: Home's entry carries its state (a dot and `working`, `running`,
  `paused`, `outside hours`), and its asking the person something counts in Home's word. `/s/<its id>` opens Home;
  Home's head links its own page's TUI and Terminal (`?tab=`), which stay its page whichever tab is picked.
- **Working hours.** The console's tick runs the schedule (`createOrchestrators`): in the hours it starts the
  orchestrator, or resumes yesterday's, and holds it (`scheduledUntil`), so it never pauses for being idle nor stops at
  its lifetime. At the end it is stopped once its turn is over (not while it works or a message is going in), as its
  person would stop it, with `its working hours ended`; a turn still going 4 hours on is stopped all the same. It is
  started once per stretch of hours: one its person stopped, or one that failed to start, waits for the next; one that
  stopped by itself starts again, three times at most. A start the console refused is tried again after 10 minutes,
  and Right now says why. Turned off, it starts no more, and one running goes back on its person's own limits.
- **Told when something needs its person, and woken for it.** While it is on, the console watches the person's own
  private sessions (`watch`: each change to one as the fleet saves it, and each tick for its pull requests' chips,
  `prChips.mjs`): one that starts to ask them something (`needs-you`), asks the orchestrator itself a question (`reply
  --question`, below), fails to start, or stops with its work unfinished (not by a person, not an idle pause, not after
  its turn was done), and a pull request of theirs that becomes ready to merge (approved, no check failing or running),
  gets a failing check, or has changes asked for. Their orchestrator and review and QA runs never count, and nothing
  else is said: a session that works, waits in line or is done tells it nothing. What happens in 30 seconds
  (`WAKE_BATCH_MS`) is gathered, anything no longer true by then (a question answered) is left out, and the
  orchestrator is sent one note. One running gets `[Woodshed] Needs your person: "Fix the sync" (a1b2c3d4) asks a
  question or waits for an approval · PR #12 checks failed, from "…" (…)`, at any hour, held as any message until its
  turn is over and it is at its prompt, never typed mid-turn; a question asked of it is left out of its note, since the
  question's own message reaches it. One starting gets the note once it is at its prompt. One not running is woken for
  it, with **When it runs** `needed`, or outside the hours with `wake`: resumed, or started if it never ran, by the same
  start as its hours, with `[Woodshed] While you were stopped: …`; one stopping is woken once it has stopped. The note
  names ids, titles, pull request numbers and the console's stop reasons only, so a session that has seen production
  data is named and nothing more. A woken one is not held for hours: it pauses on its person's own limits. A refused
  start is shown on My settings, as in the hours, and not asked again for 10 minutes. In the hours nothing is woken (one
  its person stopped stays stopped, and a question's message to it waits, held, for their Resume), nor with `off`
  outside them. A console that just started has seen nothing change yet, so
  what was already waiting wakes nothing: a pull request a session already had is read for the first time after the
  start, and that read is where it stands, not a change. Shared sessions assigned to the person are not watched.
- **Sessions reply to it.** A session its person started themselves (New session, the command line) has no starter:
  while their orchestrator is on, the session API names it to the session (`GET /sessions`'s `orchestrator`), and
  `woodshed-session reply` and `reply --question` go to it, as a message from any session of theirs does (Sessions that
  start sessions, below). The session's rules (`session/prompt.md`) have it send a question there as well as asking in
  its own terminal. One that is on but has never run is named too, with no id (`notStarted: true`): `reply` sends to
  `POST /orchestrator/messages`, which keeps the message on the sending session (`forOrchestrator`, five at most), and
  types it into the first orchestrator to run, whoever starts it (`orchestrator: held message sent, it runs now`). A
  question sent so reads as asked of the orchestrator, and the watch starts one for it as it wakes one (When it runs
  `needed`, or outside the hours with `wake`); a message that is no question starts nothing. A console that restarts
  with such a question open gathers it again as its watch starts, so the start is not lost with the batch's timer. With the orchestrator off, `reply` says `no session started this one, and your person has no
  orchestrator on: ask your person here` and sends nothing. A session the orchestrator started, `--separate` or not,
  keeps it as its starter (`startedFrom`) and replies to it as any started session does. A session with a starter
  replies to that starter, which follows it. A session that has seen production data sends nothing: its start token
  is refused with 403 from its taint on, so neither its words nor its question reach the orchestrator, and its note
  says only its state.
- Not built yet, and kept for it: `send`, sending the answers it is sure of. Its rules say to draft.
- The console logs `orchestrator: started for working hours`, `resumed for working hours`, `not started` with `why`,
  `working hours ended, stopping once its turn is over`, `stopping, its working hours ended` and `back on its person's
  session limits`; for a note, `something needs its person` with the session and its kinds, then `told, something needs
  its person` (running), `woken, something needs its person`, `started, something needs its person`, `told while it
  starts`, `not told, its messages say it already` (running, with only questions asked of it), or `not woken` with `why`; and
  `userSettings: orchestrator changed` with what was saved.

### Todos from GitHub, the command line and sessions

Beside the Todos drawer, three places add todos (`console/todos/store.mjs`), each through its own sign-in and each marked
with where it came from (`source.kind`). Each adds a todo only for a person whose Todos switch on My settings is on
(`viewPrefs.todosOn`, passed in from `installation.mjs`), with the Todos routes' own words: `Todos are off for you: turn
them on in My settings` for the asker, `@<login> has Todos off: they turn them on in My settings` for another member.

- **A `/woodshed todo [title]` comment** on an issue or pull request adds a todo for whoever commented, with the issue
  linked and `source: {kind: 'github', url}`, and starts no session (`fleet.mjs`, `todoFromComment`). The title is the
  rest of the comment's first line, else the issue's own title; further lines are its notes. The console reacts to the
  comment and replies `Added to @<login>'s todos.` It takes the same path as any `/woodshed` comment: the webhook's or the
  poll's, whichever comes first (`claimComment`), the repo's switch for comments (Sessions from GitHub on its settings
  page), and the same write-access check; a commenter who is not on People gets nothing, since they could never see
  it, and one whose Todos are off is told so on the issue. The console logs `fleet: todo added from a comment` with the issue, the login and the todo's id, `fleet: todo
  comment ignored` with why, and `fleet: todo from a comment refused` with the store's reason (also replied on the
  issue). The Webhook events page records it with the outcome `todo`.
- **`woodshed todo`** on a person's computer (cli/README.md, "Todos"): `list`, `add` (marked `source: cli`), `show`,
  `done` and `start`, through `/api/my/todos` with the command line's token (`cliSessions.mjs` lists the routes; a
  todo's removal, hand-over and edits are the page's alone).
- **`woodshed-session todo`** in a My Woodshed session (`session/startSessions.mjs`), on its start token: `add` and `list`
  through the session API's `GET` and `POST /todos`, and `show`, `edit`, `step`, `link`, `unlink`, `hand-over`, `done`,
  `reopen`, `remove` and `start` through `/todos/<id>[/<action>]` (`sessionStarts.mjs`), the Todos drawer's own actions on
  one of the person's todos, as them. `step` changes one step on the todo as it is then (`POST /todos/<id>/steps`, the store's
  `changeStep`), never the whole list put back, so a step the drawer changed meanwhile is kept: a numbered step is sent
  with its text as read, and one that is no longer that step answers 409 `that step changed since it was read`. It acts as the session's person: a todo is theirs
  unless `--for <login>` names another member (as People spells them; anyone else is refused, and one whose Todos are
  off answers 409), and says it came from the session, `{kind: 'session', sessionId}`,
  or from their orchestrator, `{kind: 'orchestrator', sessionId}`. A session that has seen production data is refused
  with 403, as its other calls are, so nothing it saw reaches a todo: an add is asked again right before it is made,
  so a lockdown that started while the call was on its way refuses it too. Both routes ask, as the session's other
  writes do, that its person is still on People and still writes to the repo, and both answer 404 `off: true` while
  the person's Todos are off. Its orchestrator adds one when its person says
  "remind me to…" (`session/orchestrator.md`), and may mention one left open for days in their working hours. The
  console logs `sessionStarts: todo added` with the session and the todo, or `sessionStarts: todo refused` with why.
  `todo done <id>` marks a todo done (its history says `done: a session marked it done`, never which session), and
  `todo done <id> --when-merged` ties the calling session to it as a session started from the todo is, so the todos'
  watch ticks it once a pull request of that session's merges (`todos/watch.mjs`): its pull requests merged already
  go in the todo's `tickedPrs` at the tie, so an earlier merge never ticks it, and its history says `tied a session to
  it, done when its pull request merges`. Every todo the session API answers with is shown as the drawer shows one
  (`todoShown`): no `tickedPrs`, and only the linked sessions that are the person's own, since a todo handed over keeps
  its earlier owner's private sessions. The session's rules
  (`session/prompt.md`) and the first prompt of a session started from a todo (`todos/api.mjs`, `todoPrompt`) tell it
  when to. `todo start <id>` starts a session as `woodshed-session new` does (nested under the calling one, no looser
  mode) with the todo's prompt, linked to the todo; one handed over or removed while the session launched answers 201
  with the session and `notLinked` (`sessionStarts: session started, the todo not linked`). Every start asks again
  right before the launch whether the calling session's lockdown began during its checks, and starts nothing if so. A hand-over goes only to someone on People whose Todos are on (409
  otherwise), and a todo of anyone else answers 404, as one that does not exist. Each change is asked again right
  before it is made of a session's lockdown, as an add is. The console logs `sessionStarts: todo changed` with the
  action, `todo tied to the session, done when its pull request merges`, `todos: session started from a todo` with
  `from`, or `sessionStarts: todo change refused` with why.

### Sessions that start sessions

Claude in a My Woodshed session can hand a piece of work to a new session of the same person's: asked to "open a
session for X", it writes the new session's first prompt as a full brief and runs `woodshed-session new --prompt-file
<file>` (`session/startSessions.mjs`; the session's rules say how, `session/prompt.md`). The new session is an ordinary
private session of that person's, with a branch of its own, and `woodshed-session list` and `get <id>` say how each it
started is doing: its state, branch, pull request, last line and link. The two are not tied together otherwise:
stopping one does nothing to the other.

- **The credential is its own** (`console/sessionStarts.mjs`). At each launch of a private session the console makes a
  start token, `wst_` and 64 hex, keeps only its sha256 on the session (`startTokenHash`, which `publicSession` never
  sends to a page) and hands the token in `WOODSHED_START_TOKEN`. The entrypoint writes it to
  `/tmp/woodshed-start-token` (mode 0600) and unsets it before anything starts (`keepStartToken`), so neither statusd nor
  the app it starts has it in their environment; `woodshed-session` reads the file. It works only on the session API's
  `/sessions` routes, never on `/api/cli` or a page, which no browser reaches, and refuses any call with an Origin. It
  does nothing once the session stops (the hash goes with its run), and a resume makes another. A session's app, which
  runs as the same user in the same container, can read the file if it goes looking: what the token can do is bounded
  instead, below. `ownsSessionToken` knows it too, so a host routes the call to its installation as it does the session
  token's.
- **Who gets one**: a running private session, never a shared one, a question from Slack, a review or QA run, or a
  session that has seen production data (its prompt could carry that data to an untainted session; a taint after the
  launch makes the token do nothing: every route answers 403 `this session has seen production data`, and the console
  logs `sessionStarts: refused, the session has seen production data`).
- **The start** is New session's own (`startMine` in `server.mjs`), as the session's owner: their Claude token (or Codex
  sign-in, or for `--agent grok` or `opencode` their own Grok Build or OpenCode sign-in saved on My settings, the same
  `signInRefusal`; Resume asks it the same way), their databases, write access to the project's repo (the session's own unless `--repo` names another
  project), and the project's readiness; the owner must still be on the console and still have write access to its repo on GitHub, checked as for a command
  line token (once an hour per person, `createWriteAccess`): New session's project check asks nothing of the default
  project, whose writers the page's sign-in rechecks. It counts
  in their My Woodshed sessions and waits in line past the limit, and a hosted console bills it as any session. Its
  permission mode is the starting session's, never one it picks and never looser: the new agent gets the loosest of its own modes that does no more unasked (`modeForStartedSession` in `shared/agents.cjs`, which ranks every agent's modes; the console logs `sessionStarts: mode tightened for the agent` when it differs). Codex's `default` edits and runs sandboxed commands unasked, so a Codex session started from a `default` or `acceptEdits` one runs in `plan`, its read-only sandbox, where each write asks. An agent other than those `shared/agents.cjs` lists is refused with 400. A branch
  that is the starting session's own is refused. It gets nothing of the starting session's but `startedFrom`, its id.
- **Limits**: none of its own. The person's **My Woodshed sessions per person** applies as it does to New session: past
  it, a started session waits in line.
- **How it shows**: the started session's hover card and Details say **Started from** with the other's name (a link in
  Details), and the other's say **Started here** with each it started. On Mine's rail it sits under the session that
  started it while both are live (`W.railGroups`), folded or open with the toggle on the main card (`3 sessions · 1
  needs you`), and one that asks its person shows on Needs you too (design system, RailCard). Once it stops, it is on
  its own in the zone its status puts it in, Stopped most often.
- **A piece of the work, or work of its own**: by default a started session is a piece of the starting session's work:
  it is grouped under it and in its `list`. `woodshed-session new --separate` starts work of its own
  (`startedApart`): at the top of the rail, in no group and in no `list` but `--all`, still saying where it came from.
  The session's rules (`session/prompt.md`) tell Claude to choose by what it is asked: related work is a piece, unrelated
  work or work the person says they will drive is separate, and it says which it chose.
- **Moving it later**: a session's ⋯ menu (and the command palette) has **Move out of its group** for one in a group,
  which makes it separate as `--separate` would, and **Put under…** to pick another of the person's running sessions
  to put it under, a session started on its own included. That session then has it in its `list` and gets its
  questions, as if it had started it. Only the owner moves their own private sessions, never under itself or under one
  in its own group (`POST /api/sessions/<id>/group`, `fleet.regroup`). The console logs `fleet: session put under
  another` with `under` and the old `from`, and `fleet: session taken out of its group`.

The console logs `sessionStarts: session started` with `from`, the new `id` and its `status` (`queued` when it waits in line), `sessionStarts: start
refused` with `why` (`no prompt`, `same branch`, `not a member`, `write access gone`, or `start checks` with
New session's `status`), `refused, no running session has that start token` and `refused, a browser's call`. The
session's log says `Session starts on` when it got a token.

**Messages between them.** A session reaches every other private session of the same person's (never anyone else's, a
shared one, a question from Slack, a review or a QA run), on the same token and the same session API: nothing goes from
one session's machine to another's. `list --all` lists them; `list` alone the ones this session started.

- `woodshed-session send <id> "<message>"` (`reply "<message>"` for the session's starter, or with none, the person's
  orchestrator while it is on: The orchestrator, above) types it in at the other's
  prompt as the Chat tab's message is (`fleet.send`), headed `[Message from session <id> "<title>", …]` with how to
  answer and, on a line of its own, the sender's page (`Its page: <console>/s/<id>`), so the agent and its person tell
  it from what the person typed. It is held while that session works, waits in line or is paused, and typed once it is
  at its prompt again, as a held Chat message is, and never into a box holding a draft of the person's. A message over
  600 characters or 8 lines is not typed whole, which would fill the person's TUI with a wall of text going into the
  agent's box: its first lines are typed, with the path of a file in the session's `/tmp/uploads` that holds all of it,
  which the console saves there through statusd's `/upload` as it types it (`typedMessage`, `fleet.send`'s `whole`;
  `fleet: long message saved in the session, its start typed`). A session from before `/upload` gets all of it typed.
  The Chat tab draws such a message as the other session's (`From <its name>`, a link to it, the relation), never as
  the person's bubble, folded past 10 lines.
- A message from the session a wait is on answers that wait: `send … --wait` and `wait` print it (`[replied HH:MM] …`),
  and it is not typed in behind the wait, where it would be held until the waiting turn ended, which it never would. A
  wait on a session that is itself waiting on this one answers at once (`waitingOnYou`), so two sessions never wait on
  each other: a session answering a message replies and ends its turn, and `reply` never waits.
- `wait <id>` answers once it is done, needs its person, or stopped; `--reply` (and `send --wait`) once it has worked on
  what was sent, or says nothing took it up (never seen working, with nothing held, for 90 s). The console answers each
  wait within 4 minutes and the command asks again.
- `read <id>` is what it was asked and said, from its statusd's `/transcript`, tools left out. A session that has seen
  production data is never read by another (403), and what any route says of it (`get`, `list`, `wait`) carries
  nothing its agent wrote: no last message, and `tainted: true`.
- `stop <id>` and `resume <id>` are the page's Stop and Resume, with Resume's checks (`resumeMine` in `server.mjs`).
- `rename "<name>"` renames the session itself, `rename <id> "<name>"` another of the person's, as the page's rename.
- Each message is kept on both sessions (`fleet.noteMessage`, the last 20, each cut to 200 characters) once sent, a
  held one too, which is typed in once the other is at its prompt, and their Details lists the latest as **Messages**,
  a history of what was sent: From or To (Asked, Asked by for a question), the other session as a link, when,
  and the start of the text. The whole message is in the receiving session's Chat, or, for a reply handed to a wait
  (`send --wait`, `wait`), in that waiting command's output in its session.
- `reply --question "<question>"` (or `send --question`) asks something and waits for the answer: the asking session
  reads **asked a question** on the rail, as asking its person (`key: needs-you`), so its group counts it and Needs you
  shows its copy, until it is sent a message or works again after the turn it asked in (`fleet.noteQuestion`,
  `askedAt`). The person answers through the session it asked, which passes it on, or in the asking session's own Chat.

**An inbox for an agent outside Woodshed.** An agent on the person's computer, or in an app its person connected over
MCP, calls the console with a command line sign-in, and a session has no way to call it. So its answers wait on the
console until that agent asks (`console/sessionInbox.mjs`):

- `woodshed session new --inbox` and `session send --inbox` make the sign-in that called the session's return address,
  and tell its agent how to answer: `woodshed-session reply --inbox "<message>"` (`POST /inbox` on the session API),
  with `--question` when it waits for the answer. A plain `reply` goes there too when no session started this one and
  the person has no orchestrator on.
- `woodshed session inbox <id> [--wait]` reads the messages (`GET /api/sessions/<id>/inbox`), and `--after <n>` says
  which it has, which drops them (`POST …/inbox/confirm`). A read drops nothing, so an answer lost on its way is read
  again.
- **Who reads.** Each message is kept for the id of one sign-in, and a read gives those of the sign-in the call's own
  token proved to be: no call names an inbox. Another sign-in of the same person's finds none, another person's gets a
  404, and no page or session list carries them. An MCP connector that keeps a sign-in for each client it lets in so
  keeps those clients apart; two chats of one client share its sign-in, and are told apart only by the session they ask
  about.
- **Who writes.** The session itself, on its start token, to the address the console recorded. Only a private coding
  session has an inbox, and one that has seen production data, or is being locked down, neither writes to it nor has it
  read.
- **One at a time.** The last sign-in to ask has the address. Another one's `--inbox` is refused while the session may
  still be answering it (mid-turn, at a prompt, a message held or left in its box, or one typed in within 30 s), so an
  answer under way never goes to the wrong agent. That holds when the first sign-in was revoked or expired meanwhile:
  its answer is refused, and goes to nobody.
- **How long.** Until read, or its sign-in is revoked, which deletes its messages and the address; one that expired is
  no address, and what it left goes with the next message. At most 20 wait for one sign-in in one session, and all go
  with the session's record. A session handed off or made shared does not take its inbox along.
- What a message says is the session's agent's: the reader takes it as information, not as its person's instructions.

The console logs `sessionInbox: opened`, `message left` (with its number and `chars`, never its text) and `closed, its
sign-in ended`, and `sessionStarts: refused` with `action: 'inbox'` and the `status`: 404 is no address, or a sign-in
that ended. A session whose image is from before `reply --inbox` says `unknown option --inbox`: start a new one.

**Helpers beside a session's own agent.** For a side task of the same work, in the same checkout and branch, a session
starts an agent beside its own, as **+ Another agent** does, instead of a session: `woodshed-session agent new
"<prompt>" [--agent claude|codex] [--wait]`, then `agent list`, `agent send <agent-N> "<message>" [--wait]`, `agent read
<agent-N>` and `agent stop <agent-N>`. These are the session API's `/agents` routes, which reach only the calling
session's own agents and go through the page's own route (`agentAction` in `server.mjs`, `handle.agentAction`), with its
checks: a private session, never a tainted one, three at most, an agent the console allows (a Codex one's sign-in). The
agent runs in the calling session's permission mode, never a looser one, and what it is sent is headed `[From this
session's own agent]` or `[Message from this session's own agent]`, as its Chat tab shows. `--wait` reads the agents'
state every 3 s until it worked and is back at its prompt (`it did not take it up` after 90 s with nothing held for it).
The console logs `sessionStarts: agent asked for` with `from` and `agent`, then the page's `console: another agent asked
for`.

The console logs `sessionStarts: message` with `from`, `to`, the `chars` and `outcome` (`sent`, `queued`, `in-box`,
`unknown`, `answered a wait`), `sessionStarts: wait answered at once, the other session waits on this one`, `sessionStarts: session stopped`, `sessionStarts: resume` with the `status`, `sessionStarts: session renamed`, and `sessionStarts: transcript
not read` when the other's statusd did not answer.

### A repo's session image builds

A session runs the copy of Woodshed and the repo's installs its image was built with, and reads its branch's project
file with that copy: a branch that uses a field newer than the image (`has githubWorkflows, which is not a field`) fails
at start until the image is rebuilt. Where a program that embeds the console builds the session images (a hosted console,
whose builds have Woodshed's commit, the core pin, among their inputs), a session can ask about its own repo's builds
instead of starting sessions that fail the same way: `woodshed-session image` (`session/startSessions.mjs`, session/README.md).

- **The route**: `GET /image-builds` on the session API, with the session's own `SESSION_TOKEN` as a bearer, like every
  other session route: any active session, private or shared, a question, a review or a QA run. It answers `200
  {project, repo, builds}`, `builds` being the program's answer, `null` when it has no builds of that repo. The console
  asks the program about the session's own project (`sessionProjectStrict` in `projects.mjs`) and no other: nothing in
  the request names a repo, and an answer whose `repo` is another is refused. A session whose project or repo the
  console no longer has (removed since it started) gets 404, never the default project's builds. `?builtFrom=<commit>`, the commit the session's image says its
  checkout was built from (`/work/build-sha`), is handed on (7 to 40 hex, else none).
- **The hook**: `imageBuilds({session, project, repo})`, passed to `createInstallation` (below, "Embedding the
  console"). Without it the route answers 404 `this console builds no session images`, as on every console that builds
  none (a self-hosted one, whose image is built by its deploy workflow or `install.sh`).
- **Refusals**: 401 for a token of no active session, 502 when the hook throws or answers anything but an object or
  `null` (an array, another repo's builds, over 64 KB), 504 when it has not answered in 10 s
  (`IMAGE_BUILDS_TIMEOUT_MS`). The console logs `sessionApi: image builds not read, the program failed` with the
  error's class (never its message), `the program did not answer in time`, or `image builds refused, the program
  answered something else` with `why`. A read that answers logs nothing: `image --wait` asks every 20 s.

### MCP servers

Admins give sessions' claude MCP servers on Console settings' **MCP servers** card, or through its API
(`/api/console-settings/mcp-servers`, `server.mjs`'s list), which a hosting program calls as an owner behind its proxy's
identity header. Every one is reached through the console's relay (`mcpRelay.mjs`), `/mcp/<name>` on the session API
with the session's own token as its bearer, so a session never holds what a server takes to let it in. The list is
`mcpServers` in `state.json`, or an embedding program's (`mcpServers` below, "Embedding the console"), beside the one
the environment names (`woodshed-prod`, from `WOODSHED_PROD_MCP_URL`), which is changed only where it is set. Each
server (`mcpServers.mjs`, `checkServer`):

- `name` (what claude calls it), `url` (its Streamable HTTP endpoint, which the console calls), `people` and `repos`
  (GitHub logins and `owner/name`, or `*`).
- `production`: one that reads production data. Only My Woodshed sessions running claude get it, on in `/mcp` with its
  tools listed and asked about before each runs, and its first call that can return production data taints the session (below). It can be added only where the
  console can lock a session down: the docker launcher, or AWS with `prod_mcp`'s guarded network, and a session API and
  egress proxy address. Otherwise the page and the API say why.
- `shared` (ordinary ones only): shared sessions and questions from Slack get it too. A QA run or a review never gets
  any, since it runs a pull request's code, nor does a Codex, Grok Build or OpenCode session yet.
- `auth`, what the relay adds to each call: `oidc`, a five-minute token the console signs for `audience` (below);
  `header`, a header (`header`, such as `authorization` or `x-api-key`) whose value is kept in the secret store as
  `mcp-servers/<name>/header`, written once on the card or with `/header` and never read back; or `none`.

**Testing a server** (`mcpTest.mjs`, `POST /api/console-settings/mcp-servers/test`): the card's Add server and Save test
first, and each row has Test. The console itself calls the server as the relay would, with the same auth, and sends
`initialize`, `notifications/initialized` (which must be accepted) and `tools/list`. A signed token (`sub`
`console:test`, `test: true`) is made only for a saved server, to its saved address and audience: a server not saved
yet, or one typed with another address or audience, is tested with no token, so no admin can catch a token at an
address of their own and replay it to a server that trusts this console (a production server should refuse any `sub`
but `private:<login>` anyway). A saved header value goes only to its saved address's origin; a typed one wherever the
form says, and a saved value is read only while the server's address and the value's revision are still those the
caller started with, so a test or relayed call in flight across an edit sends it nowhere. The server's own words (its
name and version, a JSON-RPC error's message) come back only from a test that added nothing: one that added a header or
a token answers with the tool count and an error's code alone, since a server could echo what it was sent. The console
connects to the address its link-local check passed, never resolving the name again. No two
servers share an audience: a token the relay makes for one is never one another takes. It answers whether it was reached, the server's name and version and how
many tools it has, or one sentence saying what failed (not reached, refused what the console added, no MCP endpoint at
that path, not an MCP server). No session takes part, nothing is tainted, and neither the answer nor the log
(`mcpServers: server tested` with `ok` and `status`) carries the server's body or any secret. A failed test saves
nothing unless the admin chooses Add anyway. The console never calls a link-local address, the instance metadata's
among them, by address or by a name resolving to one: the relay and the test both refuse it.

A server added, changed or removed reaches sessions started after it; a removed one's calls are refused at once
(`mcpRelay: refused, no such server`). The fleet hands each session its servers' names in `WOODSHED_MCP_SERVERS`, and
the session writes claude's `--mcp-config` from them (`session/taint.mjs mcp-config`). The console logs `mcpServers:
server added`, `server changed` (with `productionWas` when its kind changed), `server removed`, `header saved` or
`header cleared` with who, `mcpRelay: first call relayed` once for each session and server, `mcpRelay: refused` with
`why`, `mcpRelay: auth not added` (a header with no value yet), `mcpRelay: the MCP server refused what the console
added` (a 401 or 403 from it) and `mcpRelay: MCP server not reached`.

A signed token is RS256 from the console as an OpenID Connect issuer (`oidcIssuer.mjs`: the key in the
`oidc-signing-key` secret or `oidc-signing-key.pem` in the state folder, made the first time one is signed), with
`iss` the console's address (`WOODSHED_OIDC_ISSUER`), `aud` the server's audience, `sub` `private:<login>` for a My
Woodshed session or `session:<id>` for a shared one, and `login`, `session_id`, `session_kind` and `repo`. The
discovery document and the keys are at `/.well-known/openid-configuration` and `/.well-known/jwks.json`, before
sign-in; the card shows both for the server's own configuration. A local console with no secret store yet keeps its key
in `oidc-signing-key.pem` in the state folder; once a store is chosen and the console restarts, it makes a new key there,
which the JWKS then serves: a server fetching the JWKS follows by itself, and a test token signed before it no longer
checks.

### Production access

A My Woodshed session can debug a real production bug through a production MCP server such as woodshed-prod-mcp, which
masks and audits what it returns, and the console makes sure what the session saw stays in it (`../docs/reference.md`,
"Production access", says what it covers; `../CLAUDE.md`'s Rules, why it is the one exception). Off until an admin adds
a production server on Console settings (above, "MCP servers"), or the environment names one (`WOODSHED_PROD_MCP_URL`,
with `WOODSHED_PROD_MCP_PEOPLE` and `_REPOS`).

- **The relay** (`mcpRelay.mjs`): `/mcp/<name>` (and `/prod-mcp` for the environment's `woodshed-prod`) on the session
  API. Each call goes on with the server's auth, for woodshed-prod-mcp a signed token with `aud` `woodshed-prod-mcp`.
- **The session.** An eligible session's claude gets the production server from `--mcp-config` (`/tmp/woodshed-mcp.json`),
  on in `/mcp`: claude connects and lists its tools, which the relay lets through untainted (`NON_TAINTING`; the lists of resources and prompts it answers empty itself, docs/reference.md
  "Production access"), and asks its person before a tool runs (`permissions.ask`, session/README.md). It is
  never started without the machine's Docker socket, which would let it undo a lockdown (its own, under Sysbox, stays).
- **Who can be tainted**: only a session that could use a production server when it started, first or on a Resume (`mayUseProduction` on
  its record, `fleet: a session that may use production`), which started as the lockdown needs: no machine's Docker,
  its own databases, and on AWS the guarded network. One started before a server listed it is refused (503, `started
  before it could use production`): a new session is ready for it. Its pass-through on AWS is likewise for those alone.
- **The taint** (`fleet.taint`): the first relayed call to a production server that can return production data (not `initialize`, `ping` or a list) locks the session down through the launcher
  (`lockDown`), and only then sets `taintedAt` and forwards the call; the egress proxy holds the session to the
  lockdown's rules from the moment it starts. A lockdown that fails answers the call 503 and leaves the session as it
  was. The fleet ends the app's shares, then tells the session's statusd (`POST /taint`), which points every tool at
  the egress proxy, adds `session/tainted.md` to the rules, stops the settings sync and reopens claude's conversation on
  the Anthropic proxy with web search and fetch off and its production servers alone (the relay refuses it every
  other server), typing in what changed (`taint.mjs`'s message). A resumed tainted
  session starts so (`WOODSHED_TAINTED`). Its card says **Production**, its pane bar **Production data**; it has no Share
  the app, Editor or Remote Control.
- **The egress proxy** (`egressProxy.mjs`, `githubEgress.mjs`, `egressCerts.mjs`): on `WOODSHED_EGRESS_PORT`, taking the
  session's token as its proxy credential. A tainted session reaches GitHub's hosts alone, through TLS the proxy opens
  with its own authority (made by `openssl` in `egress/` in the state folder, name-constrained to github.com): git and
  the API on its project's owner's repos that are not public, and the API's pull request writes and GraphQL mutations,
  each id checked; its own project's repo it may always read (fetch, clone, API reads), public or not, so a resumed
  session gets its branch, though it never pushes to a public one (the GraphQL document read with a tokenizer as GitHub reads it: a mutation must be the document's only
  operation, with no fragment definitions or variable defaults, each top-level field an allowed one, every value a variable, and every value that lands
  in an `ID` variable or an `id`/`…Id`/`…Ids` field checked). A guarded session not tainted yet (AWS) goes anywhere on
  the public internet, untouched, but never to the console's own network: the name is resolved and every address it
  has must be public (no loopback, link-local and so no instance metadata, private or shared ranges), and that address
  is the one dialed. A session whose launcher does not guard its egress is refused pass-through altogether
  (`passThrough`). Every tunnel an untainted session has open is cut the moment its lockdown starts (`fleet.onLocking`,
  `egress: open connections cut at the lockdown`), as are its calls to ordinary MCP servers (`mcpRelay: ordinary calls
  cut at the lockdown`), and none opens while it runs. It logs `egress: refused` with the host and why, never the path.
- **What it kept** (`sessionApi.mjs`, `fleet.mjs`): its Claude home is saved for its Resume but never copied to the
  owner's, `/claude-settings` refuses it, and its container's log is never read into the console's. It is removed
  Console settings' **Remove a stopped session that saw production data after** (24 hours, or
  `WOODSHED_PROD_MCP_REMOVE_AFTER_HOURS`) after it stops, home and attachments with it; a home that would not delete is
  tried again (`taintedHomesPending` in `state.json`). Its record goes with it, statusd's readings and all.
- **The Anthropic proxy** reads a tainted session's calls and refuses one that would have Anthropic reach the internet
  for it (`web_search`, `web_fetch`, `mcp_servers`, or an image or document anywhere in it with a `url` source):
  `anthropicProxy: refused, a tainted session asked Anthropic to reach the internet`. A POST it cannot read as JSON is
  refused too (`anthropicProxy: refused, a tainted session's call the console cannot read`).
- **Its databases**: a My Woodshed session that may use production is given a copy of its own at its first start, as
  a shared session is (`ownDatabases` on its record, `woodshed__<id>`), never its owner's `woodshed_<login>`, which the
  owner's other sessions read: `fleet: a session that may use production gets databases of its own`. The copy is
  kept while the session is on the list and dropped once it is removed (`keptIds`, the databases sweep).

What woodshed-prod-mcp could add to tie its audit to Woodshed: its audit entries could carry the token's `session_id`
and `login`, so a call is traced to the session that made it.

## Setting up the GitHub App from the console

A console with a secret store (AWS, or the local provider's secrets folder) and no GitHub App
(`WOODSHED_GITHUB_APP_ID` unset) offers `/setup/github`, and My Woodshed's setup card lists **Connect a GitHub App**
first. On one person's console with a `gh` token, the App is
optional: one that listens on loopback and asks nobody to sign in (`isOnePersonConsole`), whatever name a proxy of
theirs (Tailscale's `serve` to their own devices) reaches it by. There the card lists **Connect a GitHub App (optional)**, which never holds New session back, since sessions push
and open pull requests as that person with their `gh` token and nobody else reaches the console to sign in
(`githubAppSetup.mjs`, `optional`). An App still pushes as a bot scoped to the repo, and is what lets teammates sign in. It starts without `gh` too, but needs it for every GitHub call afterwards, the App's included: without it the
console logs `console: gh not installed, GitHub calls will fail` at start. The page has three steps:

1. **Make the App.** *Create the App on GitHub* posts GitHub's App manifest (`githubAppSetup.mjs`, `appManifest`: the
   permissions sessions and sign-in need, the Callback URL `<public URL>/auth/callback`, no webhook; not the
   **Email addresses** account permission, which GitHub refuses in a manifest and "Who is who on Slack" says how to
   add), under the repo
   owner's organization or the person's own account. GitHub asks for one confirmation and sends the browser back to
   `/setup/github/created` with a single-use code, which the console trades for the App's ID, private key and client
   secret. The key and client secret go to the secret store (`github-app-key`, `github-app-client-secret`), never to
   `state.json`; the ID goes to `state.json` under `githubAppSetup`. A state nonce ties the code to a Create click made
   here. Or paste an existing App's ID and key (and optionally its client secret and installation ID): GitHub must accept
   the ID with that key before anything is kept.
2. **Install it** on the repo. *I installed it* asks GitHub where (`GET /repos/<repo>/installation`) and mints a test
   token before saving the installation ID; the ID can be given by hand.
3. **Restart the console.** It reads its App at start (`applyStored`): `console: GitHub App from the setup page`. An App
   named in the environment wins, and with one in force the page is closed. Set up the webhook afterwards on the
   Secrets & webhooks page.

   Where something starts the console again when it exits, the step has a **Restart the console** button
   (`POST /api/setup/github/restart`, an admin's and same-origin like the page's other calls). The console answers, then
   exits with code 75 a moment later, and the page waits for `/api/me` to say sign-in is supported (only a console with
   its App has it) before sending the browser to sign in. Sessions are containers of their own and keep running. The
   exit is non-zero because systemd's `Restart=on-failure` starts a unit again only after one. The console counts as
   supervised when systemd runs it (`INVOCATION_ID` is set: the unit must have `Restart=on-failure` or `always`), or
   when `WOODSHED_SUPERVISED=1`, which a container with a restart policy needs, since Docker does not tell a
   container its policy. `WOODSHED_SUPERVISED=0` turns the button off. Anywhere else, such as a `node` started
   from a shell, the step says how to restart it by hand instead. The console logs `githubSetup: restart from the page`
   at start with `offered` and the supervisor, `githubSetup: restart asked` with who asked, or
   `restart refused, nothing would start the console again`. On AWS the setup page never shows: the base box requires
   sign-in, so its console does not start without the App in its environment.

The page and its calls are an admin's like the Secrets page. A console with no sign-in has no admin to tell apart, which
is why it is only for a console nobody else can reach, until the App exists and sign-in can be switched on.

### Which console does the automatic work

A repo can be connected to more than one console, such as your own and one on a hosted service, and each hears
the same GitHub events. Without more, each starts its own session from the label or a comment, and its own review and
QA. `pullRequests.runsOn` in the project file names the one that does, by the login its GitHub App acts as
(`acme-woodshed[bot]`, say). Any other console also leaves the QA label (`qa.autoLabel`) to it, logs `fleet: skipped, pullRequests.runsOn names another console` and
starts nothing, though sessions started from its page still run. Left out, every console acts, as before. Consoles that
act as the same App all match a login alone; `<login>/<name>` picks one of them by the name each is given
(`WOODSHED_RUNS_ON_NAME`, lowercase letters, digits and dashes), so `acme-woodshed[bot]/staging` is that App's console
named `staging`, and a console with no name matches no such line.

A pull request one of a console's own sessions opened is the exception: that console reviews and QAs it as the person
who started the session, on their plan, whatever `runsOn` names (`fleet: pull request opened by a session, run as its
starter`). Any other console skips a bot-authored pull request on a session branch (`woodshed/…`) it has no session for
(`fleet: pull request opened by another console's session, left to it`), which also keeps two consoles of one App off
each other's. So a session's pull request never falls to a team key because another console heard it first. Once a
session's record is gone (removed from its ⋯ menu, or cleared a few days after it was deleted), every console skips
its pull request, which then gets no review or QA until it is replaced.

### The reviewer App

GitHub never lets a pull request's author approve it, Apps included, and a pull request a shared session opens is the
installation's App's. So a review session (`pullRequests.review.runner: woodshed`) submits its verdict as a second App,
the reviewer App (`reviewerApp.mjs`), which asks for pull requests (write) and nothing else. Once the console has its
App, `/setup/github` offers it, and the setup card lists it right after the App, to admins (optional: sessions work
without it, only their approvals do not count). Once the rest of setup is done it stays on New session, above the form,
until the reviewer App is made:

1. **Make the reviewer App.** *Create the reviewer App on GitHub* posts its manifest (`reviewerManifest`: no webhook,
   no sign-in). GitHub sends the browser back to `/setup/github/reviewer-created`, and the console keeps the key in the
   secret store (`github-reviewer-app-key`) and the App's ID and slug in `state.json` under `reviewerApp`. No restart:
   the key is read at each review.
2. **Install it** on each repo whose review runs as a session. The project file names neither App: the console fills
   in `pullRequests.review.author` with the reviewer App's `<slug>[bot]` and `commentAuthor` with its own
   (`reviewLogins.mjs`), so renaming either App changes nothing there. The console App's login is read from GitHub when
   the console starts; the reviewer App's follows a rename from the login its next review comes back with. A login the file does name still wins. With no
   reviewer App no verdict is trusted, because sessions hold the console App's tokens and one could approve as it. The
   review's PR comment and the Merge risk check stay the installation's App's.

It asks for contents (write) as well as pull requests, because GitHub counts an approval toward a branch rule's required
review only from an App that can write to the repo. Each review still goes out with a token narrowed to pull requests.
A reviewer App made before it asked for contents needs it added in its settings on GitHub, then accepted on each
installation.

**Is it ready for a repo?** `GET /api/review-readiness?repo=<owner/name>` (`reviewReadiness.mjs`) says, for a repo the
asker may start sessions on: the project, the console App's login, whether the reviewer App is made and installed on
the repo (with its install link), what the default branch's project file says of `review`, `qa` and `runsOn`, and each
missing step with who takes it (`missing: [{key, step, by}]`, keys `repo`, `reviewer-app`, `reviewer-installed`,
`reviewer-installed-unknown` when its installation could not be read, and `runs-on` when the default branch's `runsOn`
names another console, read as the fleet reads it, App and name). Of any other repo it says only that the console does
not have it for them, and asks GitHub nothing more. Anyone signed in may read it, and so may the command line's token
(`woodshed review enable` and `status`, cli/README.md, "Review"), as its person. Each call, a cookie's or a token's, is
held to write access on the repo, asked of GitHub then (a command asks once), so a person who lost it reads nothing
more of the repo, even with a cookie sign-in has not rechecked yet (`reviewReadiness: refused, no write access to the
repo`). A token's call that carries an Origin is a page's, and is
refused. A hosting program's proxy passes it through
when it carries `Authorization: Bearer wsc_…`, as it does `/api/cli/*`. A host's reviewer App may give
`installedOn(repo)`; without it, whether it is installed is `null`. It logs `reviewReadiness: reviewer App
installation not read` when GitHub did not answer.

**On by default.** Every repo the console has is reviewed in a session, with nothing to turn on or commit: where the
project file the console reads names no `pullRequests.review` (or there is no file), the console runs by
`console/defaultReview.mjs`'s review, `runner: woodshed` on a commit whose message has `[woodshed-review]`, added by
`reviewGatesOf` in `installation.mjs` (the fleet's `reviewGates`). It only starts reviews: what a pull request waits for,
its Slack post and QA, stays the file's alone, so a repo whose file names no review posts once out of draft and green,
as before, whatever a default review said. `woodshed review start` (`reviewOnDemand`) runs by it too. The file's own
`review`, on any runner, wins; it is where a team reviews every commit, uses another tag, or adds QA (`woodshed review
enable`). The default is the review alone: `suites`, `qa`, `mergeRisk` and `runsOn` stay the file's. Each coding session
is told the tag in `WOODSHED_REVIEW_TAG` (fleet.mjs, decided at each start), which its rules use when its checkout's file
names none, so the pull requests sessions open carry it. Someone who wants no review of their own pull requests picks
none on My settings ("Who reviews"). `GET /api/review-readiness`
says what runs in `review` (`{runner, rerun, from}`, `from` being `project file` or `default`).

**A push that dismissed the review's approval is reviewed again, tag or not.** Where the repo dismisses stale
approvals, a commit pushed after the review approved takes the approval away, and nothing else gives it back: a merge of
the default branch with git's own message (`Merge branch 'main'`, `Merge remote-tracking branch 'origin/main'`) carries
no tag. So when the review's own last verdict on the pull request is an APPROVE of an older commit and GitHub lists that
review as `DISMISSED`, the next pull request event (the push, or the dismissal itself) starts a review of the head
(`approvalDismissed` in `fleet.mjs`; it logs `fleet: the review's approval was dismissed by a push, reviewing it again`).
A fix after changes were asked for still waits for the tag, so a session can push its fixes in several commits for one
review, and a repo that keeps stale approvals is not reviewed again, since its approval stands. The tag is read from the
commit's whole message, not GitHub's shortened headline, and a merge commit's counts like any other.

At each verdict the console finds the reviewer App's installation on the repo, mints a token narrowed to pull requests,
and submits the review at the reviewed commit. It logs `fleet: review verdict submitted` with `as: 'reviewer App'`, or
`as: 'console App'` when no reviewer App was made, in which case GitHub refuses an approval of the App's own pull
requests.

### The review in a session

In a running session’s Review tab, **Refresh review context** updates the diff and analysis used by the reader.
On an open pull request, **Run Woodshed review again** lets the PR author request a Woodshed review of the latest
GitHub commit, including one with a posted verdict. The request uses the same project and reviewer settings as
`woodshed review start` and reuses a review already running on that commit.

The session and the reusable Actions workflow share the common review instructions. The session prompt
(`shared/codeReview/prompt.txt`) has its own verdict and merge-risk criteria. The session writes files for the
console to post to GitHub:

- **Inline comments** (`inline-comments.json`) go on the diff's lines with the verdict. GitHub refuses a whole review
  when one comment is on a line the diff does not show, so the console then submits the verdict with the comments in
  its body (`folded: true` in the log).
- **Earlier inline comments** are in the session's context, with ids. Those by `review.author` that the head fixes go
  in `resolved.txt`, and after an APPROVE the console resolves them and the review's outdated threads, never a
  person's (`fleet: review threads resolved`).
- **Counts** (`counts.json`: `blocking`, `optional`, `round`) are logged with `fleet: review finished`, so a repo can
  follow rounds per pull request and how many findings get acted on. The review also sweeps the change for the same
  mistake in other places, marks problems in unchanged code pre-existing (once, never inline, never blocking), and
  has a separate subagent confirm each blocking finding on Medium or High merge risk: one it cannot confirm becomes optional.
- **The merge risk** is the Merge risk check and the `merge risk: low|medium|high` label, the other two taken off.
- **The PR comment** says `Reviewing`, with the spinner Claude's GitHub Action shows, as soon as the session starts, and becomes the review's comment when it ends.
  A session that ends without a review turns it into `The review did not finish` with the reason, quoted as code so nothing in it renders
  (`fleet: review ended without a report`).

### Who reviews: Claude Code, Codex, Grok Build, OpenCode, several or none

Each person picks who reviews the pull requests they open, on My settings' **Reviews of my pull requests** card
(`reviewAgents.mjs`; kept with their settings, `userSettings.mjs` `reviewAgents`): any of **Claude Code**, **Codex**,
**Grok Build** and **OpenCode**, or **No code review**. The choice is saved as `none`, `claude`, `codex`, `both`, or the
reviewers' ids joined with `+` in the registry's order (`claude+grok`; shared/agents.cjs, `reviewersOf`), and
`woodshed config set reviews` takes the same. A choice is offered only while something can run it:

- Claude Code: the team's `anthropic-api-key`, or their own Claude token while they run shared sessions on it;
- Codex: the team's `openai-api-key`, or their own Codex sign-in while they use it for reviews (below);
- Grok Build: their own Grok sign-in (an xAI key, or a `grok login` that has not expired) while they use it for reviews;
- OpenCode: an Anthropic or OpenAI API key among their own OpenCode sign-ins, while they use them for reviews.

There is no team key for Grok Build or OpenCode. With the author's own sign-in off, missing or expired, that reviewer is
not in the default. `fleet: review runs other than the author chose` says why only when a saved choice named it
(`Grok Build left out: …`). With no choice saved,
a review runs every reviewer that can: Claude Code and Codex from the team keys or the author's own sign-ins, and Grok
Build and OpenCode when the author's own sign-in is on for reviews. A Grok Build or OpenCode sign-in already saved when
that default shipped, or found later in the secret store without a save on My settings since, stays out of it (`userSettings: previous review default kept`, or `sign-ins follow the secret store` with `reviewDefault: legacy`), and saving a different one of those sign-ins first does not cover an uncached one: the switch was already on, and it
used to mean the sign-in is used when that agent is picked. My settings says **As before**, and **Include every reviewer
that can run** (or `woodshed config set reviews default`) accepts the wider default (`accepted: true` on `userSettings:
reviews of my pull requests`). A saved choice that can no longer run keeps what of
it can, else falls back the same way (Claude Code and Codex, for someone still on the previous default), and the console says why. A pull request is the
person's whose session opened it, or its GitHub author otherwise (`pullOwner`); one whose author fails the identity
checks of their Claude plan (`teamKeyReason`), or a bot, gets every reviewer the team keys can run.

The review gets `review.agents` and `REVIEW_AGENTS` (any of `claude`, `codex`, `grok`, `opencode`, `antigravity`), and
`session/review.sh` runs each, every one but Claude in the background beside it, in its own `.review/<agent>/`.
Before any of them starts, it removes the whole `.review/` folder: a branch can commit one, verdict and all, which a
reviewer that writes none would leave to be reported as its own (the pane says `The pull request carries a .review
folder of its own`).

A review leaves a run log as a QA run does (`POST /review-log`; `fleet: review run log kept`), so one that ends with no
verdict says why: the steps, how claude's pass ended (turns, cost, tool errors), what the agents said, and the verdict's
word, scrubbed by value, by pattern and by a model's second look. An ended review session's page shows it under **Run log**
(`GET /api/sessions/<id>/review-log`) to an admin and whoever started the review, and to no one else. A review is stopped
before its first checkpoint leaves none.
Codex works as in a Codex session: it reads the checkout, runs what it likes (the container is the sandbox) and writes
its verdict's files itself, in `.review/codex/`. It gets `REVIEW_CODEX_MINUTES` (20 by default), then is stopped, and
Claude's verdict goes out alone. Codex alone sends its own verdict.

**No code review** starts no session and posts nothing on the pull request. The console keeps the skip in `state.json`
(`reviewSkips`, by project and number), and what waits for a review goes on without one for that pull request: the
Slack post and its brief (the gates come without `review`, `gatesFor` in `fleet.mjs`) and QA (`reviewApproved`). A
review that runs on it later clears the skip.

The verdicts become one (`codeReview.mjs merge`, each reviewer named with its folder):

- The strictest conclusion wins, so a pull request is approved only when all approve.
- The highest reported merge risk wins. When several rate it High, the check prefers a report with a failure reason
  and a pre-merge check.
- The comment and summary have a section from each (`### Grok Build: COMMENT`), and each inline comment says whose it
  is. The review's heading names them (`## Claude Code and Grok Build review`, `reviewHeading`), which the gates read
  as the review's.
- An earlier comment is resolved when the reviewer who wrote it (its `**Claude Code:**`, `**Codex:**`, `**Grok Build:**`
  or `**OpenCode:**`, read from the
  comment records `review.sh` keeps in `earlier-comments.jsonl`) found it fixed;
  one with no such mark, or whose writer wrote no verdict, only when every reviewer that gave a verdict found it fixed.
- When one writes no verdict, the others' go out and say so.

The PR comment says `Reviewing with Claude Code and Codex` (or whoever reviews).

No sign-in ever enters the review session, which reads what anyone who can push to the pull request wrote. The
console's OpenAI proxy (`openaiProxy.mjs`) adds one of these to each of codex's calls, as the Anthropic proxy does for
claude:

- **The author's own Codex sign-in.** On My settings' Codex card, **Also use it for reviews of my pull requests** is on
  once a sign-in is saved, unless the person turns it off, as the Claude token's switch for shared sessions is. It needs
  the same checks as running a shared session
  on their Claude plan (`teamKeyReason`); a bot author never has it. The review keeps `review.codexLogin` and
  `review.codexVia`, and the session gets `REVIEW_CODEX_AUTH`:
  - `chatgpt` for a ChatGPT login, with `REVIEW_CODEX_ACCOUNT`, the login's account id (an id, no credential).
    `review.sh` gives codex a stand-in login for that account whose access token is the session's `SESSION_TOKEN`,
    refreshed just now so codex never refreshes it. codex talks to a ChatGPT backend only over https, so it is pointed
    (`chatgpt_base_url`, `openai_base_url`) at `session/chatgptRelay.mjs` on 127.0.0.1, with a certificate made for
    the run from a CA whose key is deleted at once and which only this codex trusts (`CODEX_CA_CERTIFICATE`). The
    relay passes each call on to the console's `/chatgpt/backend-api/`, where the proxy puts the author's access token
    and account on Codex's API (`codex/…`) and the account check (`wham/accounts/check`), and refuses the rest of
    ChatGPT, such as the author's chats. The console never refreshes the login (`codexModels.mjs` says why): one whose
    saved access token has run out is not used. That is the console's copy out of date, not the login ending: saving it
    again, or a Codex session's stop, renews it. codex first tries a websocket, which the relay does not carry, and falls
    back to https after five tries, a few seconds.
  - `key` for an API key, which the proxy puts on `/openai` in place of the team key.

  On a key, the author's or the team's, a review reaches only Codex's own calls on `/openai`: `/v1/responses`,
  `/v1/responses/compact` and `/v1/models`, in plain form. The key's files, vector stores, fine-tuning and the rest get
  a 404 (`openaiProxy: refused an OpenAI path a review's codex does not need`), since the pull request's code runs in
  the review. A private Codex session is its owner's, and reaches all of it as before.

  The proxy checks the switch and the sign-in at each call, so one turned off or expired mid-review stops being used
  at once.
- **The team's `openai-api-key`**, on `/openai`, for everyone else (`REVIEW_CODEX_AUTH=key`), and for an author whose
  saved ChatGPT login's access token has run out in the console. The console never renews that copy (a Codex session
  of theirs saves a newer one when it stops), so My settings' Codex row says **Expired for reviews** once its access
  token's `exp` has passed, and **Reviews can use the copy saved here until …** before. The review itself says
  **Codex ran on the team's OpenAI key, not the author's own sign-in**, so a usage limit beside it is not read as the
  author's plan, and, as for a reviewer left out, nothing of why (`codexTeamKey` on the review session).

Grok Build and OpenCode review the same way, on the author's own sign-in alone, which the console's review agent proxy
(`reviewAgentProxy.mjs`) adds to each call; the session holds only its `SESSION_TOKEN`, as the agent's API key:

- **The switch.** On My settings' Grok Build and OpenCode cards, **Also use it for reviews of my pull requests** is on
  once a sign-in is saved there, unless the person turns it off (`POST /api/my/agent-auth/<agent>/reviews`, `woodshed config
  set grok-reviews|opencode-reviews`). A first save from the command line (`woodshed sign-in push`) leaves it off until
  they turn it on; replacing a sign-in already saved leaves it as it is. It needs the same checks as Codex's (`teamKeyReason`; never a bot). With no
  reviewer choice saved, the default includes it, except a sign-in already saved when that default shipped, or found in the secret store without a save on My settings since, which stays out until they set reviews back to the default; a saved choice that leaves it out does not, unless none of that choice can run, in which case the same default runs. The review keeps `review.ownSignIns`: whose sign-in and how
  (`{grok: {login, via: 'key'|'login'}, opencode: {login, provider}}`), never the sign-in itself.
- **Grok Build** runs with `XAI_API_KEY` set to the session's token and `GROK_MODELS_BASE_URL` at the console's
  `/grok/v1`, which takes all its model traffic: `GET /v1/models`, `POST /v1/responses` (its session title on a key, and
  its turns on a login's model list) and `POST /v1/chat/completions` (its turns on a key), measured with grok 1.0.92.
  It runs with `--disallowed-tools x_search`, since `--disable-web-search` leaves xAI's X search in, and the proxy takes
  the `id` off the reasoning items it sends back on `/v1/responses` (reviewAgentScope.mjs says why). The proxy sends
  them on with the author's xAI key to `api.x.ai/v1`, or with a login's access token to `cli-chat-proxy.grok.com/v1`,
  only while its `expires_at` is ahead. The console refreshes a login that has ended, or ends within 10 minutes, when a
  review starts, when My settings or New session reads it, and on each call of a review (`grokLogin.mjs`): it reads
  xAI's `.well-known/openid-configuration` on the issuer in the login's scope (`https://auth.x.ai` alone, no other
  host), and posts a `refresh_token` grant with the scope's client id to its `token_endpoint` (a public client: no
  secret; measured from grok 1.0.x's binary and xAI's discovery document). xAI rotates the refresh token, so the
  console refreshes **only inside that sign-in's own turn** (`userSettings.agentAuthTurn`, which My settings' save, a
  session's write-back and the handing of the login to a starting session also take) and **only while none of the
  owner's Grok sessions is queued, starting, running or stopping**: such a session holds the refresh token and writes its
  own refresh back at its stop, which a refresh by the console would kill. Then the login is left as it is, the review
  leaves Grok Build out, and My settings' Grok Build row says **Expired for reviews** with why (a session of yours is
  running, xAI refused the refresh, the console could not reach xAI, or the login holds no refresh token). A session
  that starts meanwhile is in the fleet before it asks for the login, and its read waits for the turn, so it is given
  the refreshed one. xAI refusing a refresh (a 4xx but 408 and 429) is not tried again until a new login is saved,
  since sending a rotated token again can end its whole family; xAI not reached before the call was sent is tried again after a minute, but a call that may have been sent and got no answer (a timeout) is treated as refused, since xAI may have rotated the token; each call waits at most 5 s, so a session's read of its login waits at most about 10 s. The
  refresh keeps every other field of `auth.json`, and nothing of it, no token, is logged.
- **Antigravity CLI** reviews on the team's `gemini-api-key`, through the console's `/gemini` (`geminiProxy.mjs`,
  which lets a review whose `review.agents` names it use the key, as it does an Antigravity session), or on the author's
  own Google login, which spends their Antigravity plan's daily, weekly and monthly limits and no API meter. The login
  is used when they turned on **Also use it for reviews of my pull requests** under their Antigravity sign-in on My
  settings (off until they do: a login saved for sessions never reaches a review by itself, and removing it turns the
  switch off), and wins over the team key. It is offered while the console has the key or the author has that switch on.
  The review session never holds the login, as it holds no Claude or Codex login: `review.sh` gives agy a stand-in login
  that is worth nothing, and agy, which honours `HTTPS_PROXY`, goes through a relay on the session's own 127.0.0.1
  (`session/agyRelay.mjs`) that trusts only a certificate made for the run. The relay sends each call for one of three
  Google hosts to the console's `/antigravity/<host>/<path>` with the session's token, and the console
  (`antigravityLoginProxy.mjs`) adds the author's access token, read at each call, so a switch turned off or a login
  removed mid-review stops it at once (`antigravityLogin: refused, the author's login not usable`). Only the calls agy was
  measured to make pass, each with its one method (the model's turns and the reads of the account's plan and models). The
  access token lasts about an hour: the console renews it with the refresh token at Google's token endpoint, with agy's
  OAuth client, whose id is public and whose secret is the console's `antigravity-oauth-client-secret` (Secrets page, set
  once for the installation: it is the secret agy itself sends in the same call). Google's refresh token does not rotate,
  so nothing is saved back. Only a personal Google account's login (`auth_method: consumer`) is used. `session/review.sh`
  runs `agy --print` in a home of its own, and does not run it at all on a pull request that ships `.agents`, `.agent`,
  `_agents` or `_agent`, whose hooks, MCP servers and plugins agy loads in a trusted folder and cannot be told to leave out.
  What Google says of the account stays at the console: agy's reads of the profile, settings and quota are answered with
  made-up ones, its write of trajectory ACLs is acknowledged and not sent, and `loadCodeAssist`'s answer is cut to the tiers'
  ids and names and the project calls are made on, so the author's name, email, region and quota do not reach the review. Not closed: no request body is checked (the model calls are agy's own, built in the container),
  and the plan's tier and Cloud project id reach agy, which needs them.
- **OpenCode** reviews only on an API key (`{type: 'api'}`) of Anthropic or OpenAI, the first of those the author's
  `auth.json` has (`OPENCODE_REVIEW_PROVIDERS` in shared/agents.cjs), and the session gets `REVIEW_OPENCODE_PROVIDER`.
  Its own config points that provider alone at the console's `/opencode/<provider>/v1` (its `baseURL`), with the
  session's token as the key: `x-api-key` for Anthropic, a bearer for OpenAI. The proxy swaps it for the author's key,
  to `api.anthropic.com` (`POST /v1/messages`, `POST /v1/messages/count_tokens`, `GET /v1/models`) or `api.openai.com`
  (`POST /v1/responses`, `GET /v1/models`). A login (`oauth`: Claude Pro or Max through OpenCode, ChatGPT,
  Copilot) is never used: those rotate, and OpenCode's plugins reshape their calls in ways a proxy should not copy.
  Other key providers (OpenRouter, Google and the rest) are left out until each has its upstream, header and paths
  here. OpenCode picks its model itself, its default for that provider.

Each call is checked as Codex's are: only a review session running that agent with an author's sign-in recorded, the
switch and the sign-in read again at each call (one turned off, removed, expired, or an OpenCode key gone from
`auth.json`, stops at once), the provider the review started on, and only those paths, in plain form, each with the
one method it names and no query string. The rest get a 404, or a 405 for a known path asked with another method
(`reviewAgentProxy: refused a call a review's agent does not need`, with the method and the path but never a query):
the same path read with another method is another API, such as OpenAI's `GET /v1/chat/completions`, which lists every
stored completion in the key's project. A private Grok or OpenCode session never comes
here: it runs on its owner's own sign-in, directly.

Each call's body is read too (up to 32 MB) and checked before the author's sign-in is read or added
(`reviewAgentScope.mjs`). A model API takes in a body the IDs of what the author's account already holds, and reads it
for the model: OpenAI's and xAI's `previous_response_id`, `conversation`, a stored `prompt`, an `item_reference`, a
`file_id`, a `file_search` tool's vector stores or `code_interpreter`'s container; Anthropic's file sources,
`container` and `mcp_servers`. The review's agent reads what anyone who can push to the pull request wrote, and can
run commands with the session's token, so a prompt planted there could have it send one. The check is an allowlist,
not a denylist: only the fields each agent was measured to send pass, at the top level and nested (input items,
content blocks, tools), each object picked by its `type`, so a field a provider adds later is refused until it is
measured and listed. Measured in the session image with a recording stand-in upstream (`reviewInImage.mjs`, whose
`modelStandIn.mjs` prints each body's field names) over a turn with a tool call and the turn after it: grok 1.0.92
sends its whole conversation to `/v1/chat/completions` each turn and calls `/v1/responses` once, for its title, with
`store: false`; OpenCode 1.19.6 on OpenAI sends `store: false` and its reasoning items back by `encrypted_content`, with
no `id`; on Anthropic, text, thinking, tool use and tool result blocks. None sends `previous_response_id` or any other ID
of a stored object, so none passes, not even one the provider gave the same review: the only IDs that pass are the
conversation's own tool call IDs, matched within the same body. A Responses body must carry `store: false`: left out,
OpenAI and xAI store the response in the author's API project, where its members could read a private pull request's
content, so it is refused (`field: 'store'`). Beyond what was measured, only what names nothing
passes: an image given inline (base64, or a `data:` URL, never a URL or a file), a tool result's `is_error`,
Anthropic's `redacted_thinking`. Tools are functions alone; a provider's own tools have a `type` of their own and are
refused. A tool's schema and a tool call's arguments are the agent's own and not walked. A body that is not JSON gets a
400, a compressed one a 415, one over the cap a 413, and a field not listed a 403 naming the field
(`reviewAgentProxy: refused, a body a review's agent does not send`, with `path`, `why` and `field`, never a value).
When an agent's update changes what it sends, its reviews fail on that 403: run `reviewInImage.mjs` on the new image
(with `IN_IMAGE_OPENCODE_PROVIDER=openai` for OpenCode on OpenAI), read the fields it prints, and list the new ones
that name nothing.
Grok's conversation and session ids (`x-grok-conv-id`, `x-grok-session-id`, `x-grok-conv-group-id`, any
`x-grok-…-id`), which xAI may keep state by, reach xAI as ids of the review's own (`scopedId`): a UUID made from the
review session, the header and the id sent, with a key the console makes at start. The same id stays the same within a
review, so its turns stay one conversation, and no id a session sends ever names a conversation outside it.


The console logs:

- `userSettings: reviews of my pull requests` with the `choice`;
- `userSettings: own Codex sign-in for reviews`, `own Grok Build sign-in for reviews` and `own OpenCode sign-in for
  reviews` on each person's switches;
- `fleet: review session started` with its `agents` and `codex` (`own ChatGPT login`, `own key` or `team key`), and
  `grok` (`own key` or `own login`) and `opencode` (`own anthropic key`, `own openai key`) for those that run;
- `fleet: review runs other than the author chose` with `choice`, `agents` and `why`;
- `fleet: review not started` with `reason: 'the author chose no code review'`;
- `openaiProxy: first call on the author's ChatGPT login`, `on the author's key` or `on the team key`;
- `openaiProxy: refused, the author's sign-in not usable` with `why`;
- `reviewAgentProxy: first call on the author's Grok Build sign-in` (or `OpenCode`) with `via`;
- `reviewAgentProxy: refused, the author's sign-in not usable` with `why`, `refused, not a review session`, `refused,
  the review does not run it`, `refused, not the provider the review started on`, `refused, a body a review's agent
  does not send` with `why` (`not JSON`, `compressed`, `too large`, `a field not allowed`) and the `field`, and
  `upstream not reached`.

In the session's pane: `Codex reviews on the author's ChatGPT login, which the console adds to its calls` or `on a key
the console adds to its calls`, then `Codex ended (exit=…)`, and `Codex took longer than … minutes and was stopped`
when it did. Codex's own log is at `.review/logs/codex.jsonl`. Grok Build and OpenCode say `Grok Build reviews on the
author's own sign-in, which the console adds to its calls` or `OpenCode reviews on the author's own <provider> key`,
then `… ended (exit=…)`, and what the console refused (`Grok Build: @<login>'s saved Grok Build login has expired`);
their logs are `.review/logs/grok.jsonl` and `opencode.jsonl`. They take `REVIEW_AGENT_MINUTES` (Codex's by default),
set in the installation's session env, which the ECS launcher passes on as it does `REVIEW_CODEX_MINUTES` (`PER_SESSION_ENV`).

**A review asked for by hand.** `woodshed review start` (cli/README.md, "Reviewing your open pull requests now", and
`woodshed setup`'s last review step) calls `POST /api/my/pulls/<number>/review` with the project's name, which the
command line's token reaches (cliSessions.mjs). The project must be one the person may start sessions on, which asks
GitHub for their write access to its repo (projectAccess.mjs), and the fleet's `reviewOnDemand` then starts the same
review session a tagged commit does (`startReview`), on the pull request's head as it is, tag or not. It runs by the
review the fleet's gates carry: the project file's, or every repo's default where the file names none. It refuses
(`fleet: review asked for, refused` with the `reason`): 409 where the project file itself chooses another runner for
its review (`runs its review in GitHub Actions`), or its `pullRequests.runsOn` names another console, 403 a pull request whose author (or, for one a session opened, that session's starter) is
someone else, since the review runs on the author's sign-ins and choice, 409 one closed or a draft, and 409 with
`startReview`'s own reason (a review running on an older commit, the author chose no review), and 409 while another ask
for the same pull request, or a tagged commit's review of it, is still starting (one guard for both, so they start
one session). A head commit a review session is reviewing, or gave its verdict on,
answers 200 with that session instead of starting another; one whose review failed, stopped with no verdict, or whose
verdict GitHub did not take (`review.posted` false) may be asked again. A new one answers 201 (`fleet: review asked for` with the `outcome` and its `id`).

### The approval waits for QA

When QA runs here (`pullRequests.qa.runner: woodshed`) and the pull request carries the QA label, the review's APPROVE
is held instead of submitted, so "Approved" on GitHub means reviewed and tested in any repo, with no branch rule that
requires the QA check. The review's comment, the merge risk and the inline comments' context go out as usual; the
console keeps the verdict on the review session (`review.held`) and starts QA on it at once (`fleet: review approval held
until QA finishes`). When QA reports on that commit (`fleet: held approval released after QA`):

- **Pass, or Not covered:** the APPROVE goes to GitHub with QA's result as its last line, and the fixed threads are
  resolved.
- **Fail:** the verdict goes in as REQUEST_CHANGES, saying the review approved but QA failed.
- **The head moved meanwhile:** nothing is submitted; the new commit gets its own review.
- **QA could not start** (the labeler has no write access, the project is not ready): the APPROVE goes out at once, its
  last line saying why (`fleet: held approval released, QA did not start`).

Only a report on the commit the QA session started on releases an approval: a report naming another commit did not
test it.

Without the label, as when someone removed it, the APPROVE goes out at once. A QA session that never reports leaves the
approval held: removing and adding the label runs QA again, which releases it.

## Webhook events, secrets and the GitHub App's webhook

In AWS the console has two more pages: Secrets & webhooks, a tab of Settings under Console in the menu under your
avatar, and Webhook events, linked from it (from its GitHub webhook card, or its note when there is no webhook card).
Only an admin can open them (see "Sign-in"). The same menu signs
you out.

- **Webhook events** (`/events`): each message it took off the webhooks queue,
  one line each: when it came, what the console did with it (started or messaged
  a session, skipped one the poll already handled, ignored, failed), the event,
  what it was on, who sent it and the delivery id, and a status word (Acted on,
  Ignored, Skipped, Failed). Labels and comments
  it does not act on, and Slack events that are not mentions, are left out.
  Each message is one line appended to `webhookEvents.jsonl`, beside
  `state.json`; the page shows the last 7 days, and a sweep every 12 hours
  (`webhookEvents: swept` with how many it kept) takes older lines out. A
  delivery the Lambda refused never reaches the queue: GitHub's Recent
  Deliveries page shows those. When a source is switched off on Console
  settings (below), the page says so above the list.
- **GitHub webhooks** row on Console settings, under This console (`/console-settings#webhooks`): a
  switch for GitHub on the row itself, and on the Slack group's Questions row one for Slack, shown
  where webhooks reach the console (a queue, the local receiver, or the program
  it is embedded in), that turn each source off on its own. **GitHub webhooks** off, the console drops
  each GitHub delivery as it arrives, so the queue forgets it, and polls GitHub
  at full speed (`WOODSHED_POLL_SECONDS`) as a console with no webhooks does.
  The poll finds only the session label, the QA label and `/woodshed`
  comments, so what only a webhook starts stops until it is on again: QA after
  a review approves (a QA label added once the review has approved still
  starts QA), `qa.autoLabel`, review sessions started by a commit's tag, and the
  assignee's message for a session's `Needs a human:` comment. The console logs
  `webhooks: off, dropped a delivery the poll does not cover` with its `kind`
  at the first of each.
  The Slack card's **Questions** switch (only on a console that answers them) off, it drops each
  mention of its bot, which nothing else brings, and lists it as ignored. Each
  is kept in `state.json` under `webhooks.<source>`, with who turned it and
  when; the console logs `webhooks: switched` with `source`, `off` and `by`,
  then `webhooks: off, deliveries dropped from now on` with the `source` at the
  first delivery it drops, and at start `console: GitHub webhooks are switched
  off on Console settings, polling` or `console: Slack questions are switched
  off on Console settings`.
- **Live Chat** row on Console settings, under This console (`/console-settings#card-live-chat`): whether Chat shows
  claude's words as it writes them in everyone's private Claude Code sessions (`session/liveChat/README.md`), off until an
  admin turns it on. `POST /api/console-settings/live-chat` with `{"on": bool}`; each session reads it at its next start,
  as `liveChat` in the `/settings` answer. Kept in `state.json` under `liveChat`, with who turned it and when; the console
  logs `userSettings: live Chat changed` with `on` and `by`.
- **Secrets & webhooks** (`/secrets`, the second tab of Settings): groups of rows that open in place, as on My
  settings (`public/settingsRows.js`), one row per secret. A closed row says what the secret is for, when it last
  changed and whether it is set; open, it has the value behind Show and the form that sets or replaces it. A link to
  `#secret-<name>` opens that row. Replace saves a new version, so the one before stays restorable as
  `AWSPREVIOUS`. Remove deletes a secret, with its name typed, where the secret store makes a secret again on its
  next write (`createsOnWrite`), so Set on the row brings it back: local sealed files, the store this page chooses
  (Local files, or AWS Secrets Manager, where Remove deletes the AWS secret at once with every version it kept; AWS
  finishes deleting it in the background, so a Set right after waits up to half a minute for it, then says to try again; Remove names the store the page showed, and is
  refused, deleting nothing, when another tab switched the secrets manager since), or a
  host's store that says so. The AWS provider's own store, whose secrets Terraform makes, has no Remove. Never
  removed here: the GitHub App's key, client secret and webhook secret (the console holds them, and nobody signs in
  without them), the reviewer App's key (GitHub shows it once, and every review that App submits reads it), and
  Slack's two keys (Disconnect on the Slack card takes them away). Removing a team model key (Anthropic, OpenAI,
  Gemini) reaches every session on it within 5 minutes, running ones included, as the console's proxies keep the key
  they read that long; Anthropic's and OpenAI's then go on with the console's own `ANTHROPIC_API_KEY` or
  `OPENAI_API_KEY` where its settings set one. The dialog says so, and the page's note promises a restorable previous
  value (`AWSPREVIOUS`) for Replace alone. The console logs `settings: secret removed` with the name. Show reveals a session secret, since anyone who reaches the
  console can already read it in a session's terminal; the GitHub App's key is
  write-only. Slack's two keys are not listed: they are set on the Slack card
  (below, "Slack"), and a row says so. A new App key is used at once, after a test token minted with it
  succeeds. The GitHub webhook group has three rows: Connection, Payload URL and secret, and a link to Webhook
  events. Connection checks four things (the App's webhook switched
  on, the five events subscribed, the App connected to the Lambda with the
  stored secret, GitHub's last delivery accepted) and **Set up webhook** walks
  through them in three steps: the boxes only GitHub's settings page can tick
  (Active, the events, the Webhook URL), Connect (make the secret and set it on
  the App with the Lambda's URL, `PATCH /app/hook/config`), and a test label
  whose delivery the modal follows from GitHub (`GET /app/hook/deliveries`) to
  the console's events log. The Lambda rereads
  its secret when a signature fails, so Rotate secret on the Payload URL and secret row takes effect at once.

Every change says what it changes and what that affects before it goes ahead.
Replacing or rotating a secret needs its name typed; the server checks the
same word on every write, including the setup's Connect.
The console's role can describe, read and write these six secrets and no others, and
list every secret's name and dates (`ListSecrets` cannot be narrowed), so the
page loads with one CLI call. The console runs at most three AWS CLI processes
at once: each takes about 75 MB, and its container has 512 MB. So the fleet's
tick reads every session's task in one `describe-tasks`, not one each, which
would keep a save waiting behind it.

## Databases

Which database engines an installation hosts is its own: Postgres, Mongo, both, or none, each on its own (`databases`
in Terraform, which sets `WOODSHED_DATABASES`; on the local provider, the `WOODSHED_LOCAL_DB_*` it sets). Each
engine is a module in `shared/databases/` (docs/reference.md, "Databases"). Everything below is for the project file's
databases on the engines it hosts: without Mongo there is no Mongo copy, viewer, tunnel or restore, and with no database
there is no db-admin task and My settings has no Your databases. Open ▾ still has the viewers of a session whose
environment names its databases (below): only a session with no database of its own has Redis alone. The console logs `console:
databases` once at start, with `made`, the `engines` it makes a copy on, the ones sessions are `hosted` on and the ones
its `tunnel` reaches.

Each repo is checked on its own (`databaseGate.mjs`): when a repo's project file, read from its default branch, names a
database on an engine the installation does not host, no session on that repo that would get databases starts, and
every other repo still does. That repo is a **blocker**: one sentence naming the repo (`acme/api's project file asks
for a Mongo database, and this console only runs Postgres.`), the fix's steps in order (on AWS, add the engine to
`databases` in Terraform and apply; on the local provider, its `WOODSHED_LOCAL_DB_*`, or `install.sh` again with
`WOODSHED_REPO` where the install named no repo; then "Or take the Mongo database out of acme/api's project file",
linked to the file on GitHub), and the People list's admins to ask. `GET /api/my` has `projectBlockers`, each blocked
project you may start on by name (and `databasesRefusal`, the default project's as a sentence, for older pages);
Console settings' Repos card says Needs setup or Ready on each repo, with the blocker under it.

New session opens on your default repo only while it can start, else on the first that can, so a blocked repo never
shows up front while another works. The repo picker is always there, the only repo named as text with a way to add
another (Add a repo for an admin), and a blocked repo is listed with `needs setup`: picking it puts its card where the
prompt and Start were, with the numbered fix for an admin, and for anyone else "Only an admin can fix this", whom to
ask and a message to send them with Copy. My settings' Your databases lists the same cards. The API answers a start
with the reason and the first step (`Not started: acme/api's project file asks for … Add "mongo" to databases …`), and
a label, `/woodshed` comment or QA label gets the same on its issue. The console logs `console: project databases not
hosted` with the `project`, what the file `needs` and what is `hosted`, `console: project ready again`, and `fleet:
session refused, its project is not ready` or `fleet: trigger refused, its project is not ready`. A question from
Slack, which gets no database, still starts.

Every session's databases are a copy of one **template** on each engine, migrated and seeded
from the default branch, and every database has a user of its own, with its own password, the same on
each engine, that reaches nothing else:

| Database (on each engine) | User | Password | Who connects | Lives |
| --- | --- | --- | --- | --- |
| `woodshed__<session id>` | the same | `<prefix>/sessions/<id>/database` | That shared session, from the session API, and the viewers inside it | From the session's start until it ends |
| `woodshed_<login>` | the same | `<prefix>/users/<login>/database` | That person's private sessions, from the session API, and the viewers inside them | Until **Reset my data** or **Remove My Woodshed** |
| `woodshed__template` | `woodshed__template`, which cannot log in | none kept | Nobody: Postgres's is closed to connections, which a copy needs | Until the next template |

The template is the session image's: after each session build (by hand, or
every morning), the deploy workflow's session job runs the `<prefix>-refresh-db-template`
SSM document on the base box, which runs the db-admin task's `template` and
waits for it. That migrates and seeds `woodshed__template_next` from the image's
checkout, then swaps it in: Postgres by a rename, Mongo, which has no rename,
by copying it over. Each engine then writes a marker last that copies wait for
(Postgres's in the template's comment, Mongo's in a collection of its own). The
marker says which commit the template was built from, and `template` compares
it with the image's, for each database by its own `paths`; the strongest answer
is every database's, since their commands run together:

- nothing under a database's `paths` changed: the template is kept, and the task ends
  in seconds. The deploy workflow's session job makes the same check before it starts the
  task, against the last successful session build, and skips the step;
- only new migration files: a copy of the template is migrated and swapped in,
  with no seeding, which takes about a minute. If the copy's migrations fail,
  it builds from empty instead;
- anything else under its `paths`, an edited or removed migration, or a
  template that does not say its commit: built from empty, migrated and seeded,
  about four minutes.

A change to app code the seeds call waits for the next full build. A copy is
`CREATE DATABASE … TEMPLATE` and `REASSIGN OWNED` in Postgres, and `$out` with
the indexes in Mongo: seconds. A session's branch, or the default branch since the image,
can hold migrations the copy lacks, so the project's setup notes (its `setup`) should have Claude run
the database's `migrate` before the app.

Root is RDS's master user (Terraform's `database_user`, its password in RDS's own secret)
and Mongo's `root` (`<prefix>-root/mongo`), each only where the installation runs that database. Only the **db-admin task**
reads either: a one-off Fargate task, `<prefix>-db-admin`, running
`session/dbAdmin.mjs` from the session image. The console never sees a root
password. It can run the task, but only with one of these commands:

- `template`: build the template again, and swap it in;
- `reset <login>`: a person's user, and their databases as a fresh copy;
- `drop <login>`;
- `clone <session id>`, `drop-session <session id>`: a shared session's.
- `migrate <login>`, `migrate-session <session id>`: the project's `migrate` commands on a person's or a shared
  session's databases as they are, as their own user. The console runs neither: they are for a host that runs the
  task itself and changed an owner's databases outside it (put other data in a copy, say), so they hold the image's
  schema before anything uses them. Nothing is copied, emptied or seeded, the templates are not touched, and a
  project whose databases have no `migrate` logs `Nothing to migrate`. A migration that fails ends the run with
  `ERROR {"message":"migrating <name> failed (exit <code>)"}`.

After each of them, the task also closes every database to the roles that do not own it. Postgres lets every role
connect to a new database and make temporary tables there, a copy never takes its template's permissions, and a
session's own user makes databases of its own, such as a project's tests' `__test` and `__template` (named in its
`.woodshed/project.yaml`; `__`, so no login's database can be one), again before every test run. No user could read another's tables in one, but it could see the schema and hold a
connection that stops a copy. So each run revokes `CONNECT` and `TEMPORARY` from `PUBLIC` on every database but
`postgres` and `rdsadmin`, which every role needs, and the templates: a database is open only until the next run (a
shared session's start, a reset or drop, or the nightly template). Its log says `Closed databases to other users`
with how many, or names any still open.

The task definition's `entryPoint` fixes the hosts and every flag, the default project whose repo settings the
seed reads (`--project`) among them, and a run can
override only the command and the environment, from which `dbAdmin.mjs` takes
no host and Node no code (`env -u NODE_OPTIONS`). Without Mongo it has no
`--mongo-host`, and refuses a `MONGO_ROOT_PASSWORD` in its environment. Its log is in the sessions'
log group, under `db-admin/`.

Each person's own are made when they first save a Claude token, and are shown
on My settings with **Reset my data**. New session waits until they are ready.
**Remove My Woodshed** drops them. A shared session's are copied as the console
starts its container, so the two overlap, and the session waits for them at the
session API. On every tick the console drops those of each session that has
ended, however it ended: a stop, a failed start, a container that died
(`sweep` in `console/databases.mjs`). The session task definition holds no
database password at all: every session's entrypoint asks the session API for
its own.

Mongo runs with `--auth`. Its root user is made once on the base box
(`<prefix>-mongo-root`, through Mongo's localhost exception), and its
password is written to the secret, which the box may write but not read.

A session's databases open from the session's page, under **Open ▾** with
**Redis**. The session runs its own pgweb
(`/pg/<id>/`) and mongo-express (`/mongo/<id>/`) on loopback, as its databases'
user, so they reach those and nothing else (`startDbViewers` in
`session/entrypoint.sh`): on the databases the console made for it, or on the ones its environment names (the docker
launcher, a host that runs each session's own), which have no restore copy. Its statusd reports the engines whose
viewers it started (`viewers`), and Open ▾ offers those: an installation that makes no databases still shows each
session's own, and a session on a project with Postgres alone is offered no Mongo. A session from an image before
statusd said so is offered the viewers of the databases the console makes. A shared session's pgweb is locked to its
database (`--lock-session`), and so is a private session's on a database its environment names. A private
session's on its owner's own has two bookmarks instead, `your-database` and `restored-copy` (the copy Restore a Postgres dump makes,
below), with `--bookmarks-only`: its Connect button offers those two and refuses any other host, and its database
list switches only to where the owner's own user may connect. Like Redis, they go through the console to the
session's statusd; for a private session the console answers anyone but the
owner as for an id that does not exist. The image copies both from their
official images, pinned by digest. A session whose project uses Redis (its env mentions `REDIS_URL`) has its own,
with a **Redis** button on the session's page: `/redis/<id>/` goes through the
console to the session's statusd, which forwards it to redis-commander inside
the container. Sessions started before the image had redis-commander answer
`not found`.

### The editor

**Editor ↗**, under **Open ▾** in the session's pane bar (and **⋯** on a phone), opens VS Code on its checkout in a new tab, at
`https://<id>.<app domain>/__woodshed/code/`. The project file's `editor` turns it on and off (README.md, "The project
file"): with `false` the image is built without it, and a session whose checkout says `false` refuses it. The button
shows only while the session's statusd reports `editor: true`, which needs both. The session runs openvscode-server, Gitpod's MIT-licensed build of VS
Code, on 127.0.0.1:7688, started by statusd on the first request for it (`session/codeEditor.mjs`), so the first open
waits a few seconds and a session nobody opens it in never runs it.

It is on the session's app name, never the console's, because the workbench runs code the session controls: an
extension claude installs, or whatever answers on the editor's port. On the console's origin that code would act
with the console cookie of whoever opened it, an admin's included. The app's name already runs the session's own
code, and its sign-in cookie is that one session's alone (`__Host-`, so no other name sees it).

`console/editorProxy.mjs` lets in only someone who can open the session itself: the app's sign-in cookie says who,
and an app shared with members or by a link never opens the editor. It refuses a request another site sent, other
than opening its page (a sibling session's app counts as another site), and a websocket whose Origin is not the app's name, then forwards to
statusd with the session token, which statusd drops before it forwards. The editor has no connection token of its
own. Its terminal is a shell with the session's environment, as the Terminal tab's is. A console with no app domain
has no editor, and neither does a question from Slack. Sessions started before the image had it answer `not found`.

### From your own computer

Once a person's databases are ready, My settings has **From your computer**:
**Make a token** shows a command, once, which downloads
`/static/woodshed-db.mjs` (plain Node 18.3 or later, nothing to install) and runs it with
the token. It prints two connection strings and listens on localhost, Postgres
on 15432 and Mongo on 37017 (`--pg-port`, `--mongo-port` pick others), so
TablePlus, DataGrip, psql or Compass connect as if the databases were local.

Each connection the tool makes becomes one HTTPS request to the console,
`/api/tunnel/pg` or `/api/tunnel/mongo` with `Upgrade: woodshed-tunnel`. The
console answers 101 and copies bytes to RDS or the box's Mongo, the only two
places it goes (`console/dbTunnel.mjs`). Nothing new is open to the internet:
it is port 443, through Caddy, which passes the upgrade on as it does the
terminals' websockets. Postgres keeps RDS's own TLS end to end, hence
`sslmode=require` in the printed string (its name is not `localhost`).

The script has no sign-in cookie, so the token is its sign-in, as
`Authorization: Bearer wt_...`. It lasts 12 hours, and the console keeps only
its SHA-256. **Make a new token**, **Revoke**, Remove My Woodshed and the 12
hours each end it and close every tunnel it opened, and so does leaving the program's member list behind a hosting proxy
(at the next read of it, which a failed read retries every 5 s, backing off to a minute). It reaches only its owner's
databases: the console hands out their password, and the database still asks
for it.

### Restoring a dump

Your databases' **Restore a dump** on My settings puts a dump of your own, Postgres or Mongo, in place of the
template's data, in two steps (`console/dbRestore.mjs`). The page shows each as a checklist, as a session's start does:
the step running, how far it has got, how long each took, and the one that failed.

1. **Restore.** The dump is sent to the console (a bar, with Cancel), kept on its data volume only until it is
   restored, checked, and restored into a copy beside your database, `woodshed_<login>__restore`. The page counts the
   items as pg_restore goes (`412 of 1,030 items`, and the table it is on), or the collections as mongorestore does,
   then lists the copy's tables or collections with their rows, and for Postgres the newest migration in it and how
   many of the default branch's migration files (the files in the Postgres database's `migrations` folder, in the
   project file) it has not run, read through the GitHub App. Both come from the database's `migrationsTable` in the
   project file; a project with none gets neither. **Open in the database viewer** points a running private session's pgweb at the copy (its
   `restored-copy` bookmark; its Connect button goes back to `your-database`), or for Mongo opens the session's second
   mongo-express, which runs on the copy alone (`/mongo-copy/<id>/`, port 7687, `startViewers` in
   `shared/databases/mongo.mjs`). Your database is not touched.
2. **Apply to my database** (typing `apply`). Postgres: your sessions' connections are closed, your database renamed
   to `__previous`, the copy given its name, and `__previous` dropped last; if the copy cannot take the name, your
   database gets its own back. Mongo, which cannot rename a database: your data is copied to `__previous`, your
   database emptied and the copy copied in, both dropped last; on a failure `__previous` is copied back. An Apply that
   stopped half way leaves the data in `__previous`, and the next Apply puts it back before anything else. In Mongo
   that holds only for a backup that finished: the backup step writes a marker last, and replace takes it out once
   the database is right again, so a backup cut short, or one a failed cleanup left behind, is dropped, never copied
   back over newer data. Afterwards
   the card says what was applied and when, until the next restore. **Discard** drops the copy.

The page gives the commands that make a dump that applies cleanly, each in its own box, and keeps them under **How to
make a dump** once a restore has run: `pg_dump --format=custom --no-owner --no-privileges --no-comments`, with
pg_dump 16 or the `postgres:16` image for anyone whose pg_dump is another version, and `mongodump --archive --gzip` of
one database. The project file's `databases[].dump` says what they leave out (docs/reference.md, "The project file"):
`skip`, the Postgres tables whose rows come over empty (`--exclude-table-data`) or the Mongo collections left out, and
`extensions`, the only Postgres extensions the dump keeps (`--extension`), which the database's user may create. A table
other rows point at cannot be left out alone: their foreign key fails, and the restore stops. With no `dump`, nothing is
left out and pg_dump picks the extensions. The page says to run the Postgres database's `migrate` after a restore, or
to migrate it when the project file names no command. Only those formats are taken, up to 2 GB: a plain `.sql`
file would go through psql, which runs `\!` lines as shell commands in the console. The page reads a file's first
bytes before sending it, and the console checks them again. The console's pg_restore is 16, as RDS is: a newer one
sends settings Postgres 16 refuses (`SET transaction_timeout`), so a pg_dump 17 archive is refused, saying so. The
Postgres restore is one transaction that stops at the first error (`--single-transaction --exit-on-error`, with
`--no-owner --no-acl`); mongorestore runs with `--stopOnError`, every collection of the archive going into the copy. It runs in the console's
512 MB container, so it restores one collection at a time, 25 documents a batch, with `GOMEMLIMIT=200MiB`: its
defaults held over 400 MB for 47 MB of conversations, and the kernel killed it (`MONGORESTORE_THRIFT` in
`console/restoreRunners.mjs`). A restore is a whole database, never an addition: restore one dump that holds
everything, not one for some collections and another for the rest.
A failed restore drops the half-made copy. Every drop and rename ends only the person's own connections and tries
three times, two seconds apart: RDS's own (its monitoring, autovacuum) may connect to a new database for a moment,
the person may not end them, and `DROP DATABASE … WITH (FORCE)` would fail on them.

The console runs the tools itself (`console/restoreRunners.mjs`: pg_restore, psql, mongorestore, and mongosh with
`console/mongoRestore.js`), as your own database user, to the addresses the tunnel uses
(`WOODSHED_TUNNEL_POSTGRES`, `_MONGO`): what it does is what that user could do from your computer. No password
is ever an argument: Postgres's is in `PGPASSWORD`, mongosh's in its environment, and mongorestore's in a `--config`
file only it reads, deleted after. In Postgres the user owns its databases and has `CREATEDB`, which is all a restore,
a rename and a drop need. In Mongo a user can touch only the databases its roles name, so the db-admin task gives each
person's user `readWrite` and `dbAdmin` on its `__restore` and `__previous` too: when it makes the user, and on every
run for users made before (`Restore roles checked` in its log). The two names hold `__`, which no person's database
can, since a GitHub login never holds `--`: a login's `_restore` could be someone else's database. Reset my data and
Remove My Woodshed drop the copy and the backup with the rest.

## Session apps

Each running session's app answers at `https://<session>.woodshed.example.com`.
Dev servers still start only when needed: **Start app** on the session's page,
the rail or the Shared page runs the project file's `app.start` in the session,
and the button turns into **Open app** once the backend and the frontend both
answer. Claude starting them itself counts too. **Stop app** sits beside it, as
in the shed, and runs its `app.stop`, after interrupting a start still in
progress. Half an app says which half: `API down` when the page loads but every
call under it would fail, `frontend down` when only the backend answers (Start
app then starts the frontend). The GitHub comment that announces a session gives
the app's address. A project file with no `app` has nothing to start, so the button is **Set up app**
instead. It first says in a dialog what it does (Woodshed does not know how to start the app yet; the agent works it
out, saves it and starts it), since its name alone did not, then types a request into the session's claude
(`SETUP_APP_PROMPT` in `console/fleet.mjs`; held until its turn ends, as a message would be) to work out how the app
runs, write the `app` section, commit it and leave the app running. statusd reads a project with no app again every
10 seconds and on each Start app, so **Open app** shows once the file has one and the frontend answers. Claude's rules
say the same (`session/noApp.md`), so a private session offers it when the person wants to see the app, and give it
the app's address (`session/appAddress.md`) in place of a localhost one the person cannot reach.

A project file with several apps (`apps`, docs/reference.md) runs one at a time. **Start app ▾** opens a menu of their
labels, and picking one sends its name (`POST /api/sessions/<id>/app/start` with `{"app": "<name>"}`, passed on to
statusd's `/app/start`); statusd stops the app that runs first, with that app's own `stop`, then starts the one picked.
While one runs, the button beside **Open app** carries its label (`Admin ▾`) and opens the same menu, and Open app
goes to whichever runs. With one app there is no menu, and the request has no body. statusd's `/status` lists the apps
and names the one running (`apps`, `appName`); a session from an image before several apps lists none, so the console
shows it one Start app and refuses a name for it, and an older console's Start app sends no name, which starts the
default, the first.

The session has 2 vCPU, so a start is the one moment its CPU badge runs high:
both cores are busy while the app's servers load, then the container idles.
What a project's start command runs in a session, and why, is the project's to
document (its `.woodshed/`).

A wildcard DNS record and a wildcard certificate (the same DNS check as the
console's) send every `<session>.woodshed.example.com` to the console, which picks
the session from the name (`console/appProxy.mjs`) and forwards to its statusd,
which forwards to the frontend on the session's loopback. No new port opens on a
session. The app runs at `/` as it does locally: the frontend reaches its backend
through its own proxy, and an app that signs in a test user itself (a dev-only login route) never sends the
browser to its login provider, which then needs no callback for these names. The
apps sit behind the same sign-in as the console (see "Sign-in").
A console with no wildcard certificate, such as a local install on a VM named through sslip.io, has its proxy get one
per name on demand instead. Before each, the proxy asks the console on a loopback-only port
(`WOODSHED_TLS_ASK_PORT`, `console/tlsAsk.mjs`) whether the name is the console's own or a session's;
`providers/local/README.md`, "Session apps without a wildcard certificate", has the Caddyfile.
A session started before its image had **Start app** shows no app.

### Session apps on ports

A console with a single name and no wildcard, such as one person's console that Tailscale's `serve` puts at
`https://<machine>.<tailnet>.ts.net` for their own devices (`providers/local/README.md`, "From your other devices, with
Tailscale"), gives each app a port of that name instead: `WOODSHED_APP_PORTS=7701-7710`. The console listens on each
port too, on its own host, and the proxy in front maps the same port of the name to it (`console/appPorts.mjs`). A
port is lent to a session once its app is starting or up, and the session keeps it while it is active, so an open tab
keeps working; a stopped session's port goes to the next one. The session list carries each running session's
`appUrl` (null until a port is lent, when Open app and Editor ↗ go through `/auth/app`, which lends one). The console
logs `appPorts: listening` at start, `appPorts: port lent` with the `id`, `port` and the session it was `from`, and
`appPorts: no port free for the session's app` when every port is held: stop a session, or name more ports.

An app port answers its session's app alone, never the console's own pages, which would then share the app's origin;
a port lent to nobody answers 404. The console's writes and websockets need its own origin, and a port is part of an
origin, so an app's page cannot drive the console. Cookies do not keep ports apart, though: the apps share their own
cookies by name (two sessions' `session` cookies overwrite each other), and the console's app sign-in cookie could not
keep one app's viewers from another's. So app ports are for a console nobody signs in to: the console refuses to start
with them beside `WOODSHED_REQUIRE_SIGN_IN`, a hosting proxy, a host past loopback or `WOODSHED_APP_DOMAIN`, and
**Share the app** is not offered.

### Sharing the app

A My Woodshed session's app is its owner's alone, as the session is. **Share**, beside the app's button in the
session's pane bar (**Share the app…** in its ⋯ on a phone or a narrow window, and in the palette's actions for it),
lets the owner open it to more people. While members or a live link can open the app the button reads **Shared**, its
title saying who. Only the app: the terminal, Review, the Redis and database viewers, Start/Stop and
the share controls themselves stay owner-only (`canOpenApp` in `server.mjs` adds to `canOpen` for the app's name and
nothing else, and the proxy hands the app's path only the session's status port and token). The owner chooses the
audience each time, and either can be turned off:

- **Members of this console.** One switch. Anyone signed in on the People list opens `https://<id>.woodshed.example.com`
  through the console's own app sign-in. Someone who cannot sign in (no write access, not on the list) cannot use it.
- **A link anyone can open.** For someone with no account here, such as a designer without write access. The owner picks
  an expiry (1 hour to 7 days) and gets `https://<id>.woodshed.example.com/__woodshed/share?t=<token>`, shown once.
  Opening it trades the token for a `__Host-woodshed_view` cookie for that one app and redirects to `/`, so the token
  leaves the address bar. The cookie holds the same token and every request checks it again, so **Revoke**, the expiry
  and the session stopping end access at once, websockets included. A session has at most ten links. The owner may
  name a page of the app for a link to land on (`{"path": "/landing-a"}`, which adds `&next=/landing-a`): after the
  trade it redirects there rather than to `/`. `shareNext` in `appShares.mjs` keeps it to a path on the app's own
  name, never another site's (`//host`, `/\host`, a scheme) nor the console's `/__woodshed/` paths, and a `next` added
  by hand that is not one lands on `/`.

The command line does the same with `woodshed session app <id> share` (cli/README.md, "Sharing a session's app"): the four
routes take its token through `cliSessions.mjs`'s gate and answer as the page's, by the same code, owner and private
session only, refused once it has seen production data.

`state.json` keeps `appShares` (the switch, and for each link its id, a SHA-256 of the secret, who made it and when it
ends), never a token. A session that is no longer active loses all its shares at the console's next tick, so a
resumed session starts private. Neither audience is read-only: the app signs in as the session's dev user, and so does
whoever opens it, so they can use it and change its data. The proxy removes the share cookie before the app sees the
request. A link is a secret: anyone it is forwarded to gets in, and the console logs only its id (`appShares: link
issued`, `link opened`, `link refused`, `link revoked`, `members changed`, `shares ended`).

## Sign-in

In AWS the console is open to the internet behind Caddy, and asks for a
**GitHub sign-in**: anyone with write access to the repository can sign in,
through the GitHub App's own user authorization (`console/auth.mjs`). Every
page, API call, terminal, Redis viewer and database viewer needs it. A session lasts 12
hours, and write access is checked again every hour, so leaving the repository
signs you out. The GitHub user token is used once, to learn the login, and
dropped.

**The desktop app** (`desktop/`) signs in through the person's own browser, where they are usually signed in to GitHub
already (`console/desktopSignIn.mjs`). Its Sign in with GitHub opens `/auth/desktop?challenge=` in the browser, which
signs in as usual if it has to, then asks **Sign in to the Woodshed app?** as whom. Only that button, a form POST from
the console's own page (Origin checked, the page never framed), makes the code, so another program on the machine that
opens the browser with a challenge of its own and catches `woodshed://` gets nothing without the person's press. The
page after it opens `woodshed://signed-in?code=&challenge=` with a code that lives two minutes and works once; the
challenge goes back with it so the app claims only the link of the sign-in it is waiting on. The app claims it at `POST /auth/desktop/claim` with the verifier the challenge was made from (PKCE's S256), for a
session of its own, which keeps the browser session's last access check and ends when the browser's would, so
handing a sign-in to the app never extends it: signing the browser out leaves the app signed in, and the other way round. `GET
/auth/desktop/ready` says the console does this; a console behind a hosting proxy, which signs people in itself,
answers none of these, and the app signs in inside its window there, unless the program answers them itself
("Embedding the console": `handleDesktopSignIn` with its own sign-in). The ready answer's `signInPaths` are the paths the
console's pages sign in at (`/auth/start` here), which the app sends to the browser. The console logs `auth: desktop sign-in code
issued`, `auth: desktop signed in`, or `auth: desktop sign-in code refused` with `known` and `verified`.

**The woodshed command line** (`cli/`) signs in by a device code (`console/cliSignIn.mjs`), as `gh auth login` does.
`woodshed login` asks `POST /api/cli/device` for a code, prints it, and opens `/cli?code=` in the browser, which signs in
as usual if it has to, then asks **Sign in the woodshed command line?**, naming the computer, the code and when it was
asked. Only that page's button, a form POST from the console's own page (Origin checked, never framed),
approves it; Deny refuses it. The CLI asks `POST /api/cli/token` every 5 seconds meanwhile, and gets its token once.
`woodshed setup` uses `login --no-wait` to return the approval link immediately and collect the result on the next run.
`GET /api/cli/me` reports `sessionSignIns`, one boolean per personal agent sign-in of the CLI token's owner.
The device-flow POST routes (`/api/cli/device` and `/api/cli/token`) refuse a call with an Origin header, so no web page
starts a sign-in to hand someone the link of. The code lasts 10 minutes. The token (`wsc_…`) is its own kind, not the
database tunnel's: one per computer, 90 days, sent as `Authorization: Bearer`. Besides `/api/cli/*` (including
`/api/cli/settings` for shared Claude settings and own files) and
`/api/tunnel/exec/*` the token signs in to the routes listed in `console/cliSessions.mjs`. For `woodshed session` these
are `GET /api/sessions`, `GET /api/my/projects`,
`POST /api/my/sessions`, `POST /api/my/sessions/<id>/resume|remove`, `POST /api/sessions/<id>/stop|extend|limits`,
`POST /api/sessions/<id>/rename` (the title's rename, for `session rename`),
`POST /api/sessions/<id>/send` and `GET /api/sessions/<id>/transcript` (the Chat tab's Send and its conversation, for
`session send`, `wait` and `read`; the transcript of a session that has seen production data is refused the token with
409, `cliSessions: refused, a tainted session's conversation`, as `woodshed tunnel` is) and
`POST /api/sessions/<id>/app/start|stop` (Start app and Stop app; Set up app stays the page's),
while `woodshed review` uses `GET /api/review-readiness` ("The reviewer App"). For `woodshed config`
(`console/cliConfig.mjs`), `GET /api/cli/config` returns the person's choices on My settings and
never a secret, and `POST /api/my/terminal`, `/api/my/reviews`, `/api/my/codex-auth/reviews`,
`/api/my/claude-token/shared`, `/api/my/projects/default` and `/api/my/github/identity`, which the token can only ask
for: each is kept waiting for its person's own yes (`console/configConfirm.mjs`), answered 202 with the change's id, what
the console read of it (each setting, its value now and after) and its page, `/settings?confirm=<id>`, and made only
when the person presses Confirm in the dialog every page of theirs opens for it (`public/configConfirm.js`, which reads
`GET /api/my/config-confirm` and answers `POST /api/my/config-confirm/<id>/confirm|deny`, page routes the token never
reaches). Confirm runs the route with what the command line sent, under the browser's sign-in; the token reads the
answer at `GET /api/cli/config/pending/<id>` (waiting, confirmed with the view, denied, refused with the route's status
and error, or expired after 10 minutes). One that would change nothing is answered at once with that same view rather
than the page's whole My settings answer. For an admin, `GET /api/cli/config/console` answers Console settings' limits
and retention (each with its command line name, unit, bounds and value), and `POST /api/console-settings` with
`{values}` alone is kept for the same yes, the dialog naming each `Console settings › …`; the admin is checked when it
is asked (as `woodshed repo` is, `cliRepoRole`) and again by the page's Confirm (`isAdmin`), since the confirm route is
not one the page's admin check knows. `woodshed sign-in push` (and setup) uses
`POST /api/my/agent-auth/grok|opencode`, the own sign-in's save alone (never `…/remove`), answered with whether one is
saved and when. Each is answered by the page's own code as the token's
person, so it sees and changes exactly what they could on the page.
Every other route refuses it with 403, and so do those for a call with an Origin header (a page's). Those writes need no
`x-woodshed` header or Origin, which only stand between another site and the browser's cookie; each logs
`cliSessions: call` with the login, the token's id and the path, and a refusal `cliSessions: refused, not a route the
command line may call`. Like a browser's sign-in, its person must still have write access on GitHub, asked at the
token's first use and then hourly by the one check every call with a token goes through (`authenticate` in
`cliSignIn.mjs`: `/api/cli/me`, `/api/cli/logout`, these routes and the pipe into a session alike): when GitHub says no,
every command line sign-in of theirs ends (`cliSignIn: refused, write access gone`), and a `woodshed logout` that finds
it so answers that the token ended, as it asked. GitHub not answering lets the call through and is asked again 5
minutes later (`cliSignIn: write access not rechecked`). A session a terminal is connected to is not kept awake by it: `woodshed session extend` and
`limits` ask for more time, as Extend and the session's own Pause and stop do on its page. The console
keeps only its SHA-256, in `state.json` under `cliTokens`, and My settings' Command line row lists each computer with
Revoke. Remove My Woodshed, People's Remove and leaving a hosting program's list end them all. The console logs
`cliSignIn: sign-in started`, `sign-in approved` or `denied`, `token made`, `token revoked` with `by`, and `refused, a
browser's call` or `refused, the token's person is no longer a member`.

Starting a sign-in needs no identity, so at most 5 may wait from one client address (an IPv6 one counted by its /64),
and 200 on the console as a backstop: one client filling its share leaves the rest to everyone else. Past either,
`/api/cli/device` answers 429 with `Retry-After`, the seconds until the oldest of those waiting expires, and `scope`
(`client` or `console`). A code stops counting once it is collected, or denied in the browser (a denied one is kept for its CLI's next
poll, at most 200 of them, the oldest dropped first). The console logs `cliSignIn:
sign-in refused, too many waiting` at most once a minute for each `scope`, with how many it `refused` since (from any
address) and `lastFrom`, the address of the one that wrote the line. The client's address is the socket's, or, when that is a trusted
proxy, the last entry of `X-Forwarded-For` that no trusted proxy wrote (`console/clientAddress.mjs`). Caddy writes the
address it saw there and drops what the client sent, and the console's own Caddy (AWS's base box,
providers/local/README.md) and Tailscale's serve reach it from loopback, which is trusted by default. A proxy that reaches
the console from another address (Caddy in a container of its own, a load balancer) is listed in
`WOODSHED_TRUSTED_PROXIES`; until it is, every client behind it is one address. The header from anyone else is ignored,
so nobody makes up an address to get more places.

**Into a session from the command line**: `woodshed tunnel <id> -- <line>` (cli/README.md) is one request,
`/api/tunnel/exec/<id>` with `Upgrade: woodshed-tunnel`, that token, and the line base64'd in `x-woodshed-exec`
(`console/execPipe.mjs`). The console checks, as it opens and every 15 seconds after, that the token is live and its
person still on People with write access (`authenticate`, above), that the session is running and is theirs (a My Woodshed session's owner: shares come later),
and that it is not tainted or being locked down; then it sends the request to the session's statusd `/exec` with the
session's token in place of the person's, as it reaches statusd for the viewers, and copies bytes both ways once statusd
answers 101. statusd runs `sh -c <line>` as the session's user in the checkout, without `SESSION_TOKEN` or
`TERMINAL_TOKEN` in its environment, in a process group of its own. Both ways are framed (`session/execPipe.mjs`,
`shared/execFrames.mjs`): stdin and its end in, stdout, stderr and the exit code out. stdin's end is a frame, so Caddy
never carries a half-closed connection, and a connection that ends early is a disconnect, which hangs up the line's
whole process group. `pipe()` on both hops, and each end pausing on a full buffer, hold a slow side back end to end. Revoking the token (My settings, `woodshed logout`, Remove My Woodshed, People's Remove, leaving a
hosting program's list) closes its pipes at once, and so does a session's lockdown starting (`fleet.onLocking`). A
pipe is not activity: the session pauses when idle as it does without one, which ends it: keeping a session up is
done explicitly (its Extend), never by holding a pipe open. Nothing new is open: it is the console's port, through Caddy, and statusd's,
which the console already reaches. The console logs `execPipe: opened` with who, the session, the token's id and the
computer, `execPipe: closed` with its seconds, bytes and `why`, `execPipe: refused` with `why` (`not theirs`,
`tainted`, `not running`), `refused, no valid token`, `refused by the session` with statusd's status, and `session
unreachable`; statusd logs `statusd: exec opened` with the line's length (never the line) and `exec closed` with its
exit code.

**A terminal from the command line**: `woodshed session connect <id> [--shell]` (cli/README.md) is a websocket,
`/api/tunnel/term/<id>` (the TUI tab's terminal, the agent's) or `/api/tunnel/shell/<id>` (the Terminal tab's shell),
with the same token and the size it opens at in `x-woodshed-terminal-size` (`<columns>x<rows>`). The console checks it
as it does a pipe, as it opens and every 15 seconds after, and closes it on the same revokes and lockdown. It sends it
on to the session's ttyd for that tab with ttyd's credential in place of the person's token, as `terminalProxy.mjs`
does the page's. ttyd 1.7.7 also wants its credential in the terminal's first message: the console sends that message
itself, with the size asked for, as it does the page's, so `TERMINAL_TOKEN` never leaves it. No compression is asked
for. Then it copies bytes both ways. The log lines are the pipe's, with `kind` (`term` or
`shell`; `exec` for a pipe). It is the same terminal as the tab's: the agent's tmux or Herdr terminal, or the shell's
tmux, so what is typed in one shows in the other.

**A review from the command line**: `woodshed review <id>` (cli/README.md) makes the Review tab's own calls,
`/reviews/claude-<id>/...`, with the command line's token in place of the browser's sign-in, and no Origin. The review
proxy's `forCli` (`reviewProxy.mjs`) checks the token with cliSignIn's `authenticate` (live, its person on People with
write access), then lets through only a running session of that person's own: never a question from Slack, a shared
session, one that has seen production data or is being locked down (409), nor the page itself (`/review`). It forwards
as the page's calls are, with the session's token in place of the person's; what the review may write to GitHub stays
the session's rule. The console logs `console: review call from the command line` for each write, with who, the
token's id, the session and the path, and `console: review call from the command line refused` with `why` (`not
theirs`, `tainted`, `no valid token`, `a browser's call`). `woodshed session list` reads `GET /api/my/pulls` with the
same token (cliSessions.mjs), for the person's open pull requests with no session.

**A console with no repo yet** (neither `WOODSHED_REPO` nor `WOODSHED_PROJECTS`, and nothing added on the
Repos card) has no repository to ask about. It lets in the owner of the account its GitHub App is installed on: that
user, or an active admin of that organization (`console/appOwner.mjs`, asked with a token of the installation narrowed
to `members: read`, so the App needs Organization permissions, Members: read; without it the login page says so). The
first to sign in is the first member and an admin, as on any new console. Once a repo is added, write access to it is
what is asked again, at the next hourly check.

Write access alone is not enough: a person must also be on the console's list,
on the **People** tab of Settings (`console/members.mjs`, `members` and `memberRequests`
in `state.json`). An admin can invite a handle (it must have write
access), accept or decline someone asking to join, and remove another member;
nobody can remove themselves. A writer who is not on the list signs in only as
a visitor: the login page offers **Ask to join**, and lets them in by itself
once an admin accepts. Admins see a dot on their avatar while someone is
asking.

**Admins.** Each member on People has an *Admin* switch, off for a new member.
Only an admin sees the Console group in the avatar menu (Settings, whose tabs
are General and Secrets & webhooks, listed under it too, then People; Webhook events is reached from Secrets &
webhooks), and the console answers 403 to
anyone else's call behind those pages (`ADMIN_API_RE` in `console/server.mjs`;
it logs `console: admin call refused`). The pages themselves still load and say
so. Only an admin turns the switch on or off, and the last admin cannot turn
theirs off (`members: admin changed` logs each change). A console with no
sign-in, like `devConsole.mjs`, treats everyone as an admin, and so does a list
with no admin yet (the one a console starts from the people already using it),
until the first is switched on. The first person to sign in to a console with
an empty list is its first admin. Locked out with no admin left: stop the console, set `"admin": true` on your entry under `members`
in `/var/lib/<prefix>/console/state.json`, and start it again.

**The page** reads as the other settings pages do (`public/settingsRows.js`): **Asking to join** is a group of plain
rows, one per person, with Accept and Decline on the row, and is left out while nobody asks; **Members** is a group
whose box holds the table below, which scrolls sideways inside the box on a phone; and **Invite someone** (Add someone
behind a hosting proxy) is that box's last row, which opens in place on its form (`/people#invite-card` opens it).

**What each member can do.** Members is a table, one row per member, with a **Role** select and what that role can do
beside it, in words. A role is a name for one set of three switches, which the console keeps and checks
(`console/peopleRoles.mjs`): picking one sets all three at once (`POST /api/people/access`, `members: role set` in the
log), and the role shown is read back from the switches, so a list from before roles shows as roles too.

| Role | Admin | Sessions from GitHub | Can be assigned |
| --- | --- | --- | --- |
| Owner | on | on | on |
| Member | off | on | on |
| Contributor | off | on | off |
| Private only | off | off | off |

The first person to sign in to a new console is a full Owner. An owner with a switch off (behind a hosting proxy, where
Can be assigned starts off, or an admin from before roles) shows as **Owner (partly)**, with what they lack in words;
picking Owner turns the rest on. Picking any other role for yourself while you are an owner asks first, since it takes
these pages away at once and only another owner can give them back; the last owner is refused anyway. Invite someone takes a role too, picked from a table of the roles with what each can do; without one (an older page or a script), someone new has every switch
off, Private only. The switches:
- *Admin*, above.
- *Sessions from GitHub* (`githubSessions`): the `woodshed` label and
  `/woodshed` comments start or message a session for them, and they see
  shared sessions and the Everyone tab. Without it the console answers on the
  issue that nothing started, takes the label off ("How sessions start"),
  lists them no shared session, and answers 404 for one's id, as for someone
  else's private session; their rail is Mine alone, and `/all` opens Mine.
- *Can be assigned* (`assignable`, once called Engineer): see "Assigned
  sessions" above. It needs Sessions from GitHub, so it is greyed out without
  it, and turning that off turns this off too and gives their sessions back
  to Unassigned. An old `engineer` field in `state.json` is ignored: the
  switch starts off, and sessions already assigned keep their assignee.

**Claude for shared sessions.** Under a member's **Personal tokens**, once they saved a Claude token, sits My settings'
switch **Also use it for shared sessions I start** ("Your Claude token"), so an admin can set people up without asking
each (`POST /api/people/claude-plan`). Turning it on asks first, since it spends that person's plan. Under it the row says
who set it last, and when: *On by default*, *Set by them*, or *Set by @mia*. It is not a role's: their own change on My
settings, or `woodshed config set claude-token-shared`, is the latest and wins, and My settings says when an admin set it.
Without a token it would do nothing, so it is not shown, and the console refuses it (409 `@x has no Claude token
saved`). The answer says whether it is on and who set it (`claudeShared`), never the token.

**Behind a hosting proxy** there is no People list of the console's own, and no People page, unless the program
embedding the console hands over its list (`members`, "Embedding the console"). With it, People is a tab of Settings, as on any console,
after General and Secrets & webhooks, for owners (the admins there). Who is in and each person's role (Owner or
Member) are the program's: **Add someone** takes a GitHub handle and a People role, Remove and the Role column change
them there (Owner is the program's owner role, every other People role its member role), and core keeps no copy of the list (`console/hostedMembers.mjs`). Nobody asks to join, so there is no Asking to
join, accept or decline, and no dot. The switches stay the console's, in `state.json` under `memberSwitches` by
lowercased handle: *Sessions from GitHub* is on for everyone listed (it was never asked behind a proxy, and it also
gates seeing shared sessions), so only those turned off are kept; *Can be assigned* is off, as above. Someone the list
no longer has is no member, assignable or not, from the next read, and their switches are cleared then. The Slack link
works as above. Nobody removes themselves, and the last owner is neither removed nor made a member, before the
program is asked; the program's own refusal is shown as it says it.

Taking someone off the list shuts them out at once. A console that never had a list starts one from the people signed
in to it and those with My Woodshed sessions; with nobody to start from, the
first sign-in is the first member.

The login (the GitHub handle) is the key for everything a person has here. The
pages show each handle's GitHub display name instead, with the handle on hover,
or `@handle` for someone with none; Slack posts and GitHub comments keep the
handle, which GitHub turns into a mention (`console/githubPeople.mjs`). The
name comes from the sign-in, or for someone who only adds labels or comments,
from GitHub's `/users/<handle>`, asked again once a day. The console also keeps
the account's numeric id, the first one seen for each handle. GitHub frees a
handle its owner renamed away from, and another account can take it later:
that account is refused at sign-in, and its labels and `/woodshed` comments are
ignored, so it never reaches the first owner's token, databases or sessions.
Both live in `state.json` under `githubAccounts`.

**When a sign-in fails**, the login page says whose problem it is
(`signInFailure` in `console/auth.mjs`). The person's own get their own
message: no write access to the repository, a handle that was another
account's, or an expired or replayed link (GitHub's `bad_verification_code`
included). Anything else is the console's: GitHub not reached, `gh` missing or
failing, GitHub refusing the App's client secret or Callback URL, or GitHub not
saying who signed in. Then the page says only "The console could not check your
access with GitHub. Ask whoever runs it to look at its log.", and the console
logs `auth: sign-in failed` with `step` (`sign-in code`, `write access`,
`connect` or `members`) and the error's first line. No error text reaches the
page.

The login page names the repository only to a browser `/api/me` tells it to:
not a signed-out one once sign-in is required, since the repository may be
private.

Locally the console listens on 127.0.0.1 and has no sign-in: never
bind it to a public address, since a terminal is full control of a session.

The base box sets `WOODSHED_REQUIRE_SIGN_IN=1`, so sign-in is required
from the console's first start and never goes optional: with no client secret
nobody gets in, and a replaced secret is required at once. The console refuses
to start with it set and no GitHub App. Without it (a console nobody else can
reach), saving the secret only makes sign-in *available*, and the first sign-in
that completes makes it required, so a wrong Callback URL locks nobody out.

Setting it up, or locked out by a wrong or missing client secret:

1. In the GitHub App's settings (General): set **Callback URL** to
   `https://woodshed.example.com/auth/callback` (`WOODSHED_PUBLIC_URL`
   plus `/auth/callback`), and **Generate a new client secret**.
2. Save it to a file only you can read, upload it, and delete the file:
   `aws secretsmanager put-secret-value --secret-id
   <prefix>/github-app-client-secret --secret-string file://<file>`.
   On the local provider, `node woodshed/providers/local/bin/secret.mjs put
   github-app-client-secret < <file>`.
3. Restart the console on the base box (`cd /opt/<prefix> && sudo docker
   compose restart console`): it reads the secret at start. Then sign in.

Once signed in, the Secrets & webhooks tab replaces the secret without a
restart.

Sign-in's cookies belong to one host name, and GitHub sends people back only
to the console's own (`WOODSHED_PUBLIC_URL`). So once the client secret
is set, a page opened on the bare IP moves to `woodshed.example.com`.

The console's cookies are `__Host-` cookies, which a browser takes only from
`woodshed.example.com` itself, so code in a session app cannot plant or shadow
them. A session app cannot read them either, so it gets a sign-in of its own:
a page opened on `<session>.woodshed.example.com` without one goes to the
console's `/auth/app`, which, once you are signed in there, sends the browser
back with a one-time code that lives a minute. The app's name trades it for a
`__Host-woodshed_app` cookie good for that one app. The console takes that
cookie off every request before it reaches the app, and the app's other cookies
pass through. An app's sign-in rests on the console session that made it:
signing out of the console, its 12 hours running out, or the hourly check
finding write access gone signs its apps out too. Requests that are not page
loads (an API call, a websocket) get a 401 without the cookie rather than a
redirect.

- Every request must arrive by a name the console answers to: loopback, the
  machine's hostname (or its MagicDNS name), the host of
  `WOODSHED_PUBLIC_URL`, or one listed in `WOODSHED_HOSTS`. That
  stops DNS rebinding.
- Writes and terminal websockets must come from the console's own origin
  (Woodshed's `sameOrigin.mjs`), and writes also need the `x-woodshed: 1`
  header, which a cross-site form cannot send.
- The proxy adds each session's ttyd credentials, in the terminal's first
  websocket message too, and passes on nothing of a ttyd but its websocket at
  `/<kind>/<id>/ws` as written (ttyd reads `%74oken`, `//token` and `token;x` as
  its `/token`), so the browser never holds the terminal credential. It is a separate token from the one
  statusd checks all the same, and only the console can reach statusd.
- The database viewers and the Redis viewer have no login of their own, so a
  page on another site must not reach them through a signed-in browser.
  The console refuses any request to `/term/`, `/redis/`, `/pg/` or `/mongo/`
  whose `Sec-Fetch-Site` says another site sent it. A typed URL or a
  bookmark still works; a link to a viewer from Slack does not.

## Hosted mode

A service can host a console for an organization: it has already connected the organization's GitHub (its own GitHub
App, installed on their repos) and signs people in itself, in front of the console. Two settings hand both to it, so
nobody makes a second App at `/setup/github` or signs in with GitHub again. Each is off unless set, and a self-hosted
console is as it was.

**Borrowed GitHub access** (`WOODSHED_GITHUB_BROKER_URL` and `WOODSHED_GITHUB_BROKER_TOKEN_FILE`, both or
neither; `console/githubBroker.mjs`). The console has no GitHub App of its own, and refuses to start with
`WOODSHED_GITHUB_APP_ID` set too. Every installation token, for its own GitHub calls and polls and for what
sessions get from `POST /github-token`, comes from the host:

```
POST <url>
Authorization: Bearer <the file's contents, trimmed>
Content-Type: application/json

{"repo": "owner/name", "permissions": {"contents": "write", "metadata": "read", ...}}
   (either left out when not wanted: no repo when the token is for no one repo, no permissions for the console's own)

-> 200 {"token": "ghs_...", "expiresAt": "<ISO 8601>", "permissions": {...}}
   anything else is a refusal; its JSON body may say {"error": "..."}
```

`permissions` narrows the token as GitHub's own `POST /app/installations/{id}/access_tokens` does, so the host passes
it on: the console asks with none for itself, with `SESSION_PERMISSIONS` (`projectTokens.mjs`: no workflows) for a
coding session, `sessionPermissions(...)` (the same with `workflows: write`, `organization_projects: write` or both) for
one on a repo whose project file says `githubWorkflows: write`, `githubProjects: write` or both (docs/reference.md, "The
project file"), and read-only for a question from Slack. When it asked for some, the answer must give the token's
`permissions` as GitHub answered them, and a token that says nothing, or may do more than was asked, is not used
(`githubBroker: token wider than asked, not used`): a session gets no token rather than a wider one. A token asked for with `workflows` or `organization_projects` that comes back without it is not used either (`githubBroker: token narrower than asked, not used`): the session gets a narrower one (workflows alone when both were asked, else its ordinary token), and the wider one is not asked for again for 10 minutes. Each repo's token
with the same permissions is kept until 5 minutes before `expiresAt`. The file is read at each ask, so the host can
rotate it, and its contents are never logged. The console logs `githubBroker: token borrowed` with the repo, the
expiry and how long the ask took, or `githubBroker: token refused` with the status and the host's `error`, or `not
reached`. There is no `/setup/github` (404), no GitHub sign-in through the App, no **Connect
GitHub** on My settings (private sessions push with the broker's token), and no webhook: the console polls
(`console: webhooks off, GitHub access is borrowed`), and the Secrets & webhooks page keeps every secret but the
App's own. Commits are `woodshed-bot`'s, as with an App ("Who commits" in `docs/reference.md`).

**Sign-in from a trusted proxy** (`WOODSHED_TRUSTED_IDENTITY_SECRET`, at least 32 characters;
`console/trustedIdentity.mjs`). The proxy signs each request it passes on, page loads, API calls and websocket
upgrades alike, on the console's name and on the session apps' names, with a fresh header good for about a minute:

```
X-Woodshed-Identity: <payload>.<sig>
  payload  base64url(JSON {"login": "<github login, lowercase>", "role": "owner" | "member", "exp": <ms since epoch>})
  sig      base64url(HMAC-SHA256(secret, payload))
```

The signature is compared in constant time, and an expired header, one whose `exp` is more than 5 minutes ahead, a
forged one, one signed with another secret or none at all signs nobody in: a page goes to `/login`, which says to come in through the host, and an API call or a
websocket gets a 401, as without a session today. The header is then the only sign-in, required from the first
request (which satisfies `WOODSHED_REQUIRE_SIGN_IN` and a console bound to a public address): the console has
no GitHub sign-in, no session cookie, no Sign out and no **Connect GitHub**. The host says who is in, so there is no
People list and nobody's write access to the repo is asked (nor, for another project, to its repo); everything else
that hangs off a login works as signed in, My settings, private sessions and each person's secrets
(`users/<login>/claude-token`) among them. `role: owner` is an admin (Secrets & webhooks, Webhook events, Console
settings); `member` is not, and gets 403 there. With no People list, nobody can be assigned a shared session, and the
`woodshed` label and `/woodshed` comments start sessions for anyone with write access to the repo, as the console
checks them: there is no Sessions from GitHub switch to ask. A program that hands over its own list of who is in (the
`members` hook, "Embedding the console" below) gets People back, as a tab of Settings, with those switches.

A session's app takes the header on its own name: `/auth/app` on the console sends the browser straight on to the
app's `/__woodshed/auth`, with no code, and every app request, the editor's and the websockets included, is signed in
by its header alone. An app's name that gets no header there answers 403 rather than sending the browser round again
(`app: no identity from the hosting proxy on the app's name`). Share links work as they do elsewhere, for whoever the
proxy lets through. The console never passes the header on to a session (the app, the editor, the terminals and the
viewers), where the session's own code could replay it within its minute. A refused header logs `trustedIdentity:
identity refused` with `why` (`forged`, `expired`, `too long`, `malformed`, `bad identity`), at most once a minute for
each.

Writes still need the console's own origin and `x-woodshed: 1`, and terminal websockets its own origin: the proxy
signs every request a signed-in browser sends, a cross-site one too. `woodshed-db.mjs`'s tunnel keeps its own token,
which is not refused when the host later lets someone go: it lasts at most 12 hours. The console logs `console:
hosted mode` with which of the two are on at start.

**One person's console** (`WOODSHED_ONE_PERSON=1`, or `config.onePerson: true` for an embedding program). With no
People list of its own (a program's is not counted) a hosted console cannot count who uses it, so the host says when it is one person's own, such as a
personal workspace: the rail then shows one list of every session, with no Mine | Everyone switch. Without it, Mine
still lists the shared sessions each person started, since nobody can be assigned one here.

## Embedding the console

`console/installation.mjs` is one console without its servers: `createInstallation` builds the fleet, GitHub clients,
secrets, settings, pages and session API from a config in `loadConfig`'s shape and the services that hold its data and
run its sessions, and returns `handle` and `upgrade` for the console's server, `sessionApi` for the session API's, and
`start` and `stop` for its loops. `stop` is async: await it before removing or reusing the state folder, since it
resolves once the egress proxy's certificates being made there are done (each `openssl` run is given 30 s at most).
It does not wait for a loop's run already under way or for the OIDC signing key's file, which may still write there.
`startConsole` builds one from the environment and serves it. Another program can build one from services of its own (a
`store` from `openServiceStore` over its own load and save, a launcher, secret and home stores in the providers' shapes)
and serve it from its own servers. It can also pass:

- `trusted: {userFor(headers)}`: who the request is from, where the program signs people in itself, as a hosted-mode
  proxy's header says on a single console.
- `config.githubBroker.source`: a GitHub token source called in the process (`createInProcessBroker`), with the HTTP
  broker's checks and cache.
- `userMenu(headers)`: what the program adds to the user menu and the settings pages' side list (`menuOf` in
  `server.mjs`, `designSystem/components/MenuGroups`), `{subtitle?, you?, groups?, sections?}`: `subtitle`, a line under
  the person's name on the user button; `you: [{label, href}]`, the person's own pages, after My settings under their
  name in the menu and in the side list's You group; `groups: [{label, items: [{label, href?, current, note?}]}]`, what
  the person switches between, after those, the one in use `current: true` (it needs no `href`); and
  `sections: [{label, items: [{label, href, items?: [{label, href}]}]}]`, the program's own headed groups after the
  Console group, in the menu and the side list, an entry with its own pages under it as Settings has its tabs (listed
  always in the menu, and in the side list on those pages). Each `href` is a path on the console's name or an http(s)
  address, text is cut at 100 characters, fifty links in all, and anything else is dropped; a hook that throws adds
  nothing and logs `console: user menu not given`. A group with no label and no `current` items, the way to put links
  under the name before `you`, is still read as `you` links: move them to `you`.
- `settingsTabs(headers)`: tabs of the program's own pages on Settings, `[{label, href}]`, after General and Secrets &
  webhooks (`settingsTabsOf` in `server.mjs`: at most eight, each `href` a path on the console's name, the rest
  dropped; a hook that throws adds none and logs `console: settings tabs not given`). The program serves each page
  itself, rendered with `settingsFrame({title, body, current, heading?, tabs?, login?, linkQuery?, styles?})` from
  `server.mjs`: its own HTML (`body`, which it has escaped) under the title Settings and the tabs, with `current` (the tab's `href`) marked,
  in the settings pages' frame, with the side list and avatar menu (`public/hostSettings.js`). A page that is one of
  `userMenu`'s `you` or `sections` entries instead passes `heading`, its title in place of Settings, and `tabs`
  (`[{label, href}]`, paths, at most eight), the row under it, such as the entry's own pages, or none: `current` then
  marks its entry in the side list and menu, and its tab in the row and among the entry's pages. `styles` are its
  stylesheets (paths), loaded after the console's, so its rules use the design system's variables and follow the
  theme; it scopes them to `.host-page`, which holds its part. Its forms and links stay the program's. Someone who is not an admin sees the program's tabs alone, and Settings in the Console group opens the
  first of them; with no tabs, nothing changes for them. It draws its part with the console's own components, made on
  its server by `settingsMarkup.mjs` (designSystem/components/SettingsRows, "From a program's server"), so it looks
  like the console's pages and follows the design system as it changes; their rows open in place (`public/hostRows.js`).
- `hostSettings`: settings of the program's own on the command line, `woodshed config list|get|set --scope <scope>`,
  and so on an MCP server that runs its commands (cliConfig.mjs, `GET /api/cli/config/host?scope=` and `POST
  /api/cli/config/host`): `{scope, label, note?, list({login}), check?({login, key, value}), apply({login, key, value})}`.
  `scope` is a lowercase word other than `my` and `console` (such as `org`), `label` how the confirm dialog names them
  (`Organization settings`), `note` a line it adds (`They apply to everyone in Acme.`). `list` answers the person's
  view, `[{key, label, kind, value, help?}]` (`kind` `switch`, its value `on`/`off` or a boolean, or `text`, one line),
  or null when they may not read them (403); up to fifty, a key `^[a-z][a-z0-9-]{0,63}$`, and a text value that looks
  like a key or token is left out. A set is checked by the console (one line of at most 200 characters, never a
  credential's shape, a switch `on` or `off`) and by `check`, which answers a reason to refuse it (a 400) or null, or throws an error with `shown: true` and a
  `status` to refuse it so (a 403 for someone who may not change it, before any dialog), and is then
  kept for the person's yes as any config set; on Confirm, `apply` makes it, as that person, and checks again that they
  may: it throws an error with `shown: true` (and a `status`) to refuse it in its own words. A hook that throws
  otherwise is answered 502 and logged (`cliSessions: the program's settings not read`, `configConfirm: the program's
  settings not changed`); nothing it holds is printed. The dialog names each change `<label> › <its label>`.
- `configConfirm`: where settings changes asked from the command line wait for their person's yes
  (`createConfigConfirm()` from `console/configConfirm.mjs`), kept in memory. A program that makes the installation
  again while it runs (its settings changed) passes the same one each time, so a change waiting, or
  answered and not yet read by the command line that asked it, outlives the installation it was asked of.
- `repoPage({name, repo, headers})`: groups of the program's own on a repo's settings page (Console settings → Repos →
  Repo settings), after the console's, for what it keeps about the repo: its session image's project file, the data its
  sessions start from. Async; it answers markup from `settingsMarkup.mjs`, `{markup, scripts}`
  where its groups need scripts to work (an upload's: paths on the console's address, at most eight), or `null` for
  none. The admin's view of the repo carries it as `host: {html, scripts}` (`GET /api/console-settings/repos/<project>`),
  and the page puts the markup in as a template's contents, so no `<script>` in it runs, then loads each script once:
  markup from `settingsMarkup.mjs` alone, which escapes every value, never a string the program built some other way. A
  script listens on the document, or for `woodshed:host-groups` on `window`, which the page fires each time it draws the
  groups anew (a save answering with new ones). Its forms post to the program, which sends the page back to
  `/console-settings/repos/<project>#<row>`, opening that row. A hook that throws, or answers anything else, adds none
  and logs `repoSettings: the program's groups not given`; the page is shown without them.
- `envSources: {view, forSession}`: a source of the program's own for an env file's installation values, such as a
  secret manager, in place of the values an admin typed ("Repo settings" below, "A program's source"). Both are async
  and must answer fast: the first is asked on each read of a repo's settings, the second at each session's start.
  - `view({name, repo, keys, headers})` is for the pages: `keys` are the env file keys the repo's project file names,
    and it answers `null`, or for some of them `{label, on, keys?, markup?, scripts?}`: `label`, the source's name as
    people read it ("Vault", 1 to 40 characters); `on`, `true` when sessions get this file's installation values from
    the source; `keys`, the names of the variables it sets while on, never a value; `markup`, its own controls for this
    file, made with `settingsMarkup.mjs` (never a string), which the repo's page draws inside the file's installation
    layer; `scripts`, as `repoPage`'s, loaded once into the page's head when the repo's page is drawn, whichever rows
    are open. A script may listen for `woodshed:host-groups` on `window`, fired once for each file's controls drawn
    anew (`detail.node`), and only after every script the page just added has loaded or failed, so one never misses
    the controls a link opened (`?file=<key>`). Its forms post to the program, which sends the page back to
    `/console-settings/repos/<project>?file=<key>`. The views carry `source: {label, on, keys}` on the env file, and
    the admin's `html` and `scripts` too; My settings never gets the controls. A hook that throws, or answers anything
    else (a label too long, a key that is no variable's name, markup that is a string), adds nothing for the repo and
    logs `repoSettings: the program's env sources not given`; the pages are then the typed values' alone.
    The line says what kind of thing was wrong (`why`, and the env file's `key` from the project file), or for a
    throw which of JavaScript's error classes it is (`error`): never its message, the name or the code it gave
    itself, nor anything else the program wrote.
  - `forSession({name, repo, session: {id, owner}})` answers `null`, or the text (`NAME=value` lines) of each env file
    whose source is on, by key. A session is handed that text as the file's installation layer, in place of the typed
    one, which stays kept and is not read; a key with no typed values is handed out too. A key must be one the console
    knows as an env file's: one the repo's project file names (on its default branch), or one the console keeps values
    for. Any other is dropped and counted (`sourceKeysDropped` on `repoSettings: handed out`), never handed on or named,
    since a session's own log names the keys it gets; with the project file unread, that is every key the console keeps
    no values for. The program keeps its own
    fallback for a source that does not answer: text that is not a string, or over the 64 KB a typed value may be, leaves
    that file's installation layer with none, never the typed text, since the page says it is not used; an answer under
    a name that is no env file's key is dropped. `repoSettings: env source text refused, the installation layer handed
    out as none` counts them (`refused`, and `notAKey`, `notText`, `tooLarge`) and names none. A hook that throws,
    answers no object, or has not answered in 10 seconds (`ENV_SOURCES_TIMEOUT_MS` in `repoSettings.mjs`, under the 15 a
    session waits) says nothing of which sources are on, so the typed values are handed out (`repoSettings: env sources
    not read, the typed values handed out`, with `why`, and for a throw the error's class, never its message or
    code). The 10 seconds are for the answer and the check of its keys together: where a key needs the project file
    read and that is not done when they are up, the file counts as unread (`repoSettings: project file not read, a
    source's keys the console keeps no values for are dropped`), and the read goes on for the next start. The console keeps none of a source's text and logs nothing the program wrote.
- `stillSignedIn({login, headers})`, behind `trusted` only: whether the person who opened a page's live session list
  (`GET /api/sessions/live`, "How the rail keeps up" above) is still signed in with the program, `true` or a promise of
  it. The console asks it before the opening list and each change it sends on that stream, with the headers of the request that opened it,
  and refuses or ends the stream on anything but `true`, a throw, or no answer in 2 s. The identity header the stream opened with stays good for its
  minute after the program took someone out, so without this hook a hosted console sends no live list at all
  (`GET /api/sessions/live` answers 404) and its pages poll every 5 s, each poll signed in afresh by the program. It is
  asked often, up to ten times a second for each open page while sessions change: answer from memory.
- `standalonePage({title, body, brand: {label, href, icon?}, groups?, current?, login?, signOut?, dialog?, refresh?, styles?, scripts?})`
  from `server.mjs`: a page of the program's that stands outside any console, such as a first visit before there is a
  console to be in. It is the settings pages' frame drawn by the server, the program's name (and its mark, `icon`, a path) heading the side list in
  place of Back to sessions, its `groups` of links under it and Sign out posting to `signOut`, with the design system's
  stylesheet and `hostRows.js` and no console script, so it asks no console anything. `dialog` is a step drawn over it
  (`settingsMarkup.mjs`'s `dialog`), the page inert behind; `refresh` reloads it after that many seconds.
- `members: {list(), add({login, role, by}), remove({login, by}), setRole({login, role, by})}`, with `trusted` only
  (given without it, `createInstallation` throws): the program's own list of who is in, for the People page (above,
  "Sign-in", behind a hosting proxy). `list()` answers `[{login, role, note?}]`, `role` `owner` or `member` (an
  entry with another role, or that is no GitHub handle, is left out and logged); `note`, a few words People shows
  under the person (`hasn't signed in yet`), is plain text on one line, cut to 80 characters, and left out (the person
  kept) when it is not text. The others change it, `by` being the owner who did, and resolve once done. `add` may
  resolve to `{told}`, one sentence of what the program did about it (`We emailed them a link.`), which People shows
  after the add in place of its own `Nothing is sent to them: tell them the link.`; plain text, cut to 200 characters,
  and `told` in `/api/people/add`'s answer (`null` when the program said nothing). Owners are the admins, as the proxy's header says. Core keeps no copy of the
  list: it reads it at start, and keeps the answer 5 seconds. The fleet asks who may start a session from a label or be
  assigned one as it goes, without waiting, so it is answered from the list as last read, which is read again in the
  background once it is older; People's own reads, and each change made there, wait for a fresh one. Until a first
  list is read nobody is in (`members: the program's list not read at start`). Core keeps each person's switches:
  *Sessions from GitHub* on and *Can be assigned* off for someone new, cleared when they leave the list. Only someone
  on the list starts a session from GitHub (a label or `/woodshed`), as intended: the list is who is in. Each read
  gives the shared sessions of anyone it does not have back to Unassigned, so someone dropped while the console was
  down is released at the next start. An empty list while core knows of someone (the last list read, a stored switch
  or an assigned shared session) is kept from: the last list stays, nothing is cleared or released, and it logs
  `members: the program's list came back empty, kept the last one`; a console that never had anyone takes it as it
  is. People never empties the list, since nobody removes themselves and the last owner stays. A call that
  throws an error with `shown: true` shows its message on the page as it is; any other is logged (`members: the
  program failed a change`) and answered 500. Without the hook a hosted console has no People, as before.
- `signOut(req)`, with `trusted`: how the program signs someone out, for the user menu's **Sign out**, which a
  hosted console otherwise leaves out since it signs nobody in itself. The menu posts to `/auth/sign-out` as on a
  console of its own; the console refuses a post from another site, then calls `signOut` with the request (its
  cookies are the program's) and answers 303 to the `location` it returns (a path or an https address, else `/`)
  with its `setCookie` (one or a list). One that throws answers 500 and logs `console: sign-out failed`.
- `config.linkQuery`: query parameters every link the console hands out carries (GitHub comments, Slack posts,
  `SESSION_URL`, the copied New session link), for the program to route them.
- `newId`: how session ids are made, when they must be unique beyond the installation.
- Where the program signs people in itself (`trusted`), the desktop app's routes are its own to answer, since core's
  sign-in is off: `handleDesktopSignIn` (`desktopSignIn.mjs`) with an `auth` of the program's (`visitorFor` says who
  the browser is signed in as, `desktopCode` issues a code for them when they press Sign in, `claimDesktopCode` makes
  the app a session of the program's), the codes from `createDesktopCodes` (`auth.mjs`), and `signInUrl(back)` and
  `signInPaths` for the program's sign-in page.
- The command line's routes are core's own (`cliSignIn.mjs`): `/cli` is behind the program's sign-in like any page, and
  `/api/cli/*` carries its own token in `Authorization`, so the program's proxy passes those through without its
  sign-in, as it does `/api/tunnel/*`. When a request carries `Authorization: Bearer wsc_…`, also pass through the
  session routes listed in `cliSessions.mjs` (the own sign-in's save among them) and the six settings writes listed in
  `cliConfig.mjs`. The console checks
  the token itself and refuses it on other routes.
- `cliDevices`, from `createCliDevices()` (`cliSignIn.mjs`): for a program serving several installations at one address,
  one waiting room for the command line's sign-ins that it gives them all. `POST /api/cli/device` and `/api/cli/token`
  carry no sign-in, so the program answers them itself, with `handleCliApi` and a `createCliSignIn` on that same room;
  the installation whose `/cli` page the person approves the code on makes the token, in its own state and checked by
  its own `allowed`, when the command line next asks, and the token's answer says that installation's `about`. The
  page names the org it signs in to, and asks again if the browser has moved to another installation since it showed,
  told by the installation's own id (`cli.id`), so two with the same name and org are still told apart.
  Every later call carries the token: `inst.cli.owns(headers)` says which installation holds it (no check of `allowed`,
  nothing written), and the program sends the request there, which answers or refuses it as its own. A program that
  answers `GET /api/cli/me` itself passes the installation's `sessionSignIns` to `handleCliApi`: without it the answer
  has none, and `woodshed setup` cannot tell whether Claude Code and Codex are connected.
- `repos: {list?(), add({repo, name?, by}), remove({name, repo, by}), names?}`: where the program keeps the
  installation's repos, which it built `config.projects` from, so Console settings' Repos card changes them there and
  core keeps no list of its own (`addedProjects`, above under the Repos card). `list` answers what Add a repo offers:
  `{repos: [{repo, private}] (or owner/name strings), grant: [{account, href}], install, complete?}`, the links
  `https://` only. Core takes connected repos out of the Add a repo picker. Set `complete: true` only when the list
  includes every repo the App can reach, including connected ones. The CLI can then tell when a repo has lost access.
  `add` checks the repo, keeps it, and answers the project as the program
  named it, `{name, repo}`; `remove` takes one off. Either throws an error with `shown: true` (and `link: {href, text}`
  where the fix is a page, such as giving the GitHub App access) for a refusal the page shows as it is; core refuses
  the default project, a repo with sessions on it, and a repo or name already there before it asks. `names: false` when
  the program names each repo itself: the page then asks for no name, and one sent is refused.
- `projectReadiness({name, repo})`: why sessions cannot start on a project, where the program knows something core
  does not (its session image is not built, an install secret has no value). Async; it answers `null` when the
  project is ready, or a blocker without `project` and `repo`, which core fills in:
  `{reason, fix: [{text, href?, label?}], ask?: {who, text?}}`. `reason` is one plain sentence naming the repo;
  `fix` the steps someone who can fix it takes, in order, each with an optional link (`href`, https or a console path
  such as `/console-settings`) and its button text (`label`); `ask` whom someone who cannot should ask (GitHub logins)
  and an optional message, ready to send. Core asks it before its own database check, on each look at New session, My
  settings and Console settings and at each start (an answer is kept 10 seconds), and shows and refuses with it as
  with its own (above, "Databases"); a link that is neither https nor a path, or a step with no text, is dropped. A
  hook that throws blocks nothing: core logs `console: project readiness not read` and runs its own check.
- `imageBuilds({session, project, repo})`: the session image builds of a session's own project, for the session API's
  `GET /image-builds` and `woodshed-session image` (above, "A repo's session image builds"). Async; asked only for the
  calling session's project, with `session: {id, owner, kind, startedAt, builtFrom}` (`kind` is `private`, `shared`,
  `ask`, `qa` or `review`; `owner` null for a shared one; `builtFrom` the commit the session's image says its checkout
  was built from, or null), never the session's token. It answers `null` when it has no builds of `repo`, or an object
  of its own, at most 64 KB, which the session gets as it is. The command prints these fields of it, all optional:
  - `current`: the build the calling session runs, `{id, corePin, repoCommit, pushedAt}`, null when the program cannot
    place it (an image from before its records, or one it did not build).
  - `serving`: the build new sessions get now, in the same shape.
  - `latest`: the newest build of the repo, `{id, state, corePin, repoCommit, queuedAt?, startedAt?, pushedAt?,
    failure?}`, `state` one of `queued`, `building`, `pushed`, `failed`, and `failure` one short line of why it
    failed.
  - `newerWanted`: true when a newer image is wanted than `serving` (its inputs changed, such as the core pin, and no
    build of them has been pushed yet), whether or not it is queued.
  - `repo`, when given, must be `repo`, else the answer is refused.
  `image --wait` ends when `latest.state` is `pushed` and `newerWanted` is not true, or `latest.state` is `failed`;
  an answer with no `latest` (or a state that is none of the four) and no `newerWanted` ends it with exit 1, since it
  cannot say a build was pushed. A
  hook that throws or does not answer in 10 s answers 502 or 504 and logs the error's class, never its message.
- `hostApp: {login(), reviewer?}`: the App whose GitHub access the program lends (`githubBroker`), which the console
  cannot ask GitHub about itself. `login()` answers its `<slug>[bot]` (or null while unknown), asked each time, so the
  console trusts its comments, the QA label it adds (`qa.autoLabel`) and a review session's PR comment as that App's.
  `reviewer` is the program's reviewer App: `{login(), configured(), submitReview({repo, number, event, body, sha,
  comments})}`, as `reviewerApp.mjs`'s, through which review sessions' verdicts are submitted and trusted. Give it
  `installedOn(repo)` (true or false, throwing when GitHub fails) and `view()` (`{installUrl}`) too: without them
  `woodshed setup` and `woodshed review status` say of every repo that the console cannot tell whether it is
  installed (`reviewer-installed-unknown`), with no install link and nothing logged. Without a `reviewer`,
  no verdict counts (above, "The reviewer App"), and the console offers no reviewer App setup of its own. Logged as
  `console: GitHub App from the host`.
- `mcpServers: {list(), save({server, by}), remove({name, by})}`: where the program keeps the MCP servers sessions get
  (above, "MCP servers"), so Console settings' card and its API change them there and nothing goes to `state.json`.
  `list` answers the servers in the API's shape (each is checked, and one that does not check is left out with
  `mcpServers: a server from the program left out`); it is read at start and after each change. `save` is handed the
  server as core keeps it, with `headerSavedAt`, `updatedBy` and `updatedAt`, to keep as it is; a header's value stays
  in the console's secret store, never the program's list. A program that only adds servers for its people can call
  the API instead, as an owner.
- `woodshedUpdate: false`: no Woodshed card on Console settings, no dot on the avatar for it (`updates` is left out of
  `/api/me`), and no update check, for a program that deploys Woodshed itself. Its update routes
  (`/api/console-settings/updates`, `/check`, `/update`) answer 404, as on a console that runs from no git clone (below,
  "Console settings").
- `githubConnect: {clientId(), clientSecret(), href}`, behind `trusted` only: Connect GitHub on My settings through
  the program's GitHub App, for a console with no sign-in of its own. Connect sends the person to `href` (a path),
  where the program signs them in with its App's user authorization and hands GitHub's answer to the code to the
  installation's `connectGitHub({login, answer})`, then sends them to `/settings?connected=1`; `login` is who signed in
  here, and GitHub must say it is them. From there it is the Connect GitHub above (`githubUser.mjs`): kept in
  `provider.secrets` at `users/<login>/github`, refreshed and ended with `clientId()` and `clientSecret()`, and handed
  to that person's private sessions alone. The program's App is installed beyond this console's repos, so the token is
  always scoped by GitHub: to this console's repos of the session's repo's owner when the project file's `githubAccess`
  is `full` (`sessionApi: github access for a private session` logs `repos`), and to the session's repo alone when it is
  `repo` or the file cannot be read (logs `repo`); a session that gets no scoped token pushes as the App. The
  installation's `disconnectGitHub(login)` is Disconnect, for when the person leaves. `automatic: true` says the
  program connects people on its own (on their first page, say): My settings then shows the connection as a status,
  "Pushes as @you", or, unconnected, says it did not happen and offers Connect as the way back. Without a secret store it is off
  (`console: Connect GitHub off, the host gave no secret store to keep tokens in`).
- The installation's `matchSlack({login, emails})`, for a program that signs people in itself: the Slack match core's
  own sign-in makes (`slackPeople.mjs`), which links a member's Slack user from the verified emails on their GitHub
  account so People shows it and assignment pings reach them. Call it as they sign in, with `emails()` answering those
  emails (GitHub's `/user/emails`, which a GitHub App's user token reads only with the account permission Email
  addresses: read); it is called only when a look is due, at most once a day, and never over a link set by hand on
  People. Someone the program's `members` list does not have is not matched (`skipped`). It never throws, and answers
  `linked`, `unmatched`, `manual` or `skipped`; Slack's bot needs `users:read.email`.
- A launcher's `progress(sessionId)`: the steps a start waiting for room is at, when the wait is the program's own,
  such as a machine it sets up for the sessions (`providers/README.md`, "A wait's progress").
- A launcher's `keptMachine(sessionId)`, for one that keeps a stopped session's machine between its runs: `null` for
  none, else `{outdated}`, true when that machine was made from an older image of the session's repo than a new session
  gets. The stopped private session's page then offers **Resume on the latest image** beside Resume, and the console
  passes that start `{latestImage: true}` as `start`'s third argument: the launcher leaves an outdated machine, its data
  with it, and makes a new one (`fleet: resuming a private session` with `latestImage`). One that threw answers none
  (`fleet: kept machine not read`).
- A launcher's `forget(sessionId, {why})`, for one that keeps something per stopped session (`providers/README.md`,
  "Telling the launcher a session is gone"): called when a shared session's kept data is cleaned up or a private session is
  removed, never while a Resume of it is possible. A call that threw or took over 30 s is kept in `state.forgetPending` and
  tried again every 10 minutes (`fleet: launcher not told the session was forgotten`, then `fleet: launcher told the
  session was forgotten`); it never fails or holds up the cleanup.
- `start({ deliveredWebhooks: true })`, then `dispatchWebhook(message)` for each GitHub event (`githubEvents.mjs`'s
  `toMessage` makes the message from GitHub's own payload): the GitHub poll then runs only as a fallback.

- `maxValueBytes` on the program's secret store (`providers/README.md`, "A secret store's limit on one value"): the most
  bytes it holds in one value. Your files on Repo settings, one secret per person and repo, are held to it (64 KB when the store declares
  none), so a store with no such cap, such as one sealed in a database, should declare its own.

- `createsOnWrite: true` on the program's secret store when its `write` makes a secret that does not exist yet
  (`providers/README.md`, "A secret store that makes a secret when it is first written"): the Secrets page then
  offers Set on a secret nobody has written. Without it, such a secret shows no Set.

- `slackEventsUrl: () => Promise<string|null>`: the Request URL Slack's Event Subscriptions should post to, which the
  Set up Slack dialog shows and puts in the app manifest it gives (below, "Slack"), for a program that receives Slack's
  events itself. Without it the console asks its provider's `slackEventsUrl` (`providers/README.md`); with neither, or
  when it throws (`slack: events URL not read`), the dialog says the address is unknown and how to find it, and the
  manifest has no events.
- `slackInstall: {label, description?, available?, href?, installed?}`: the program's own way to put a Slack app in a
  workspace, offered in the dialog as a second option beside "Use your own Slack app". Every word of it is the
  program's: `label` is the option's title, `description` the line under it. `available` (true when left out, or a
  function answering it) false shows the option disabled, with nothing added: the program says why in its own
  `description`, such as when it will be ready; `href` (https, or a path on the
  console) is where Continue goes when it is picked. `installed()` (async allowed) answers whether this console was
  connected that way: the card's Bot row then says installed with the option's label, and offers **Reinstall**
  (`href`) in place of Replace keys. Core has no install flow of its own: whatever `href` leads to writes the same
  `slack-bot-token` the dialog does. Without the hook the dialog opens on the own app's steps.

A Claude token, Codex sign-in or own sign-in for another agent written straight into the secret store, as
`users/<login>/claude-token`, `codex-auth`, `grok-auth` or `opencode-auth`, counts as saved, as one saved on My settings does (`userSettings: sign-ins follow the secret store`). A Grok Build or OpenCode one found that way stays on the previous review default until reviews is set back to it, including when a different one of those sign-ins was saved through My settings before this console looked the uncached one up.

## Todos

Each person's own todos: follow-ups that come out of conversations (a Slack thread, a GitHub issue, a Notion page, a
session) and would otherwise fall through the cracks. Everything of the feature is in `console/todos/`: the store
(`store.mjs`), what a link is (`links.mjs`), the routes (`api.mjs`), the tick when a pull request merges (`watch.mjs`) and
the drawer (`drawer.js`, served as `/static/todos.js`). A todo is a line, an owner and any number of links; nothing on it
is a secret, so it is kept in `state.json` under `todos`, with no secret store.

- **On or off, for each person.** My settings' Display group has a **Todos** switch, off until the person turns it on
  (`POST /api/my/todos-on`, kept with their pins in `viewPrefs`; `viewPrefs: todos turned` in the log). Off, they have no
  Todos button, T and the palette say how to turn it on, no session's card names its todo, and every todo route answers
  them 404 `Todos are off for you: turn them on in My settings`. Their todos are kept as they are. A todo cannot be added
  for, or handed to, someone whose Todos are off (409 `@x has Todos off`).
- **Whose.** A todo is its owner's alone, whatever case either side spells the handle in (`logins.cjs`): anyone else
  gets the answer for one that does not exist. There are no team todos. **Hand over…** moves one to another person,
  whose own it then is; a handle typed for an owner or a hand-over is kept as People spells it, and one People lacks is
  refused.
- **Links.** Each link's kind is read from its URL alone (`links.mjs`): a GitHub issue or pull request, a Slack message
  or thread, a Notion page, or any other page. The console reads none of them: they are shown, and a session started
  from the todo is told how to read each one with what it has (`gh`, its own Notion sign-in), and that it cannot read
  Slack.
- **Start session.** `POST /api/my/todos/<id>/start` is New session's own start (its checks, its refusals), with the
  todo, its notes, its open steps and its links as the prompt unless one is typed, and the session linked to the todo
  (`todos: session started from a todo`). The todo then lists it with its status word and pull request, and the
  session's rail card says `Todo <title>`, a link that opens the drawer on it. A todo shows only the sessions its owner
  may open, by id too: one handed over does not show its earlier owner's private sessions.
- **Ticked when it merges.** Every tick (`watch.mjs`) a todo with a session whose pull request the chips last read as
  merged is marked done by the console itself (`todos: done` with `by: null`, and `todoWatch: todo ticked` with the pull
  request). Its history says `done: its session's pull request merged`, never the address nor the session's id, which a
  later owner may not be allowed to see. Opened again by hand, it stays open: the merges that ticked it never tick it
  again (`tickedPrs`), and another pull request of its sessions, one at work when it was opened again included, still
  does.
- **The drawer.** The Todos button in the rail's foot, T, or the palette's Todos opens it over any page; `?todo=<id>` on
  any page opens it on that todo. It polls every 10 s while open, and never draws over a box being typed in.
- **Bounds.** 500 open todos for each person; 20 links, 50 steps and 20 sessions a todo; a done todo leaves the list 30
  days after it was done (`todos: done todos taken off the list`).
- **Everything that changes a todo** goes through `store.mjs` and is told to its subscribers (`subscribe`), so what acts
  on a change (a reply in the Slack thread it came from) never edits a todo itself. The console logs `todos: added`,
  `changed`, `link added`, `handed over`, `done`, `opened again`, `session linked` and `removed`, with ids and logins,
  never a title or a note.

The routes are in `console/todos/api.mjs`'s header: `GET` and `POST /api/my/todos`, and for one todo
`/api/my/todos/<id>` with `links`, `links/remove`, `hand-over`, `done`, `remove` and `start`.

## Slack

When a shared session opens a pull request, the console posts it to its
project's Slack channel (below) as `PR title #number 🟢 Low risk` (the number linked to the pull request) (🟡 Medium, 🔴 High, or
`⚪ Risk not posted` without a trusted merge risk check), with no link preview, and with its decision
brief (below) as a reply in that post's thread, once (also kept in the process's memory, so a reload's new copy does not post it again), and only after it has earned it by the
gates in the repo's project file (`pullRequests`, docs/reference.md, "The project file", read from
the default branch every 10 minutes): the `review`'s latest verdict is APPROVE, and every
job of each of the `suites` (each check run whose name starts with its `jobs`) passed on
its head commit. A suite whose workflow's `on.pull_request` path filters leave out every
file the pull request touched never runs, so it is not waited for; the console reads the
filters from the workflow file on the default branch, and waits for the suite when it
cannot. With no `pullRequests` (or no project file, or neither a review nor a suite), it
is posted once it is out of draft and none of its checks is running or failed (with no checks at all, 2 minutes after it was first seen, so they have time to show). A project
file that cannot be read holds every pull request until it can. A My Woodshed session's
pull request is never posted: it is watched instead (below). Until then the
pull request waits in `state.json` (`slackPending`), checked once a minute and
past the session's end; one closed, or still waiting after a week (a number on
the Console settings page), is dropped unposted. Once it is posted, its session stops (`posted to Slack`) and is
Finished. While it waits, a review verdict asking for changes on
its head commit, or a suite that failed or was skipped there, is typed
into the session, once each, with the `rerun` tags to put on the next commit, and a paused session is resumed with it.
A pull request older than the session is never posted: a resumed
branch's, or the one a PR's own session works on. Nor is one whose URL is on another repo than the session's
project's, since its number is read on the project's repo (`slack: pull request on another repo than the session's
project, not tracked`).

**A conflict with the base branch.** A pull request GitHub says it cannot merge (`mergeable_state` `dirty`, as once
another pull request merged under it) runs no checks, so it is never posted while it conflicts: its session hears it
should merge the base branch in, resolve the conflicts, run the tests and push a merge commit with the `rerun` tags,
once for each head commit (`slack: pull request conflicts with its base branch, its session told`). A posted pull
request is still followed for this (`slackPosted` in `state.json`), read every 5 minutes, since a push to the base
branch gives it no webhook of its own, for as long as its session can be resumed (`kept`), it is open, and its repo
(kept when it was first tracked) is still its project's, so a default project replaced by another repo never reads or
replies for the old one's number (`slack: posted pull request no longer followed for conflicts` with why). A ready pull
request whose `mergeable_state` GitHub still reads as `unknown` waits a minute for it before it is posted, and a
conflict ends an auto-merge wait at once. A conflict puts it back to wait (`slack: posted pull
request conflicts with its base branch, waiting again`) and resumes its stopped session with the conflict (`fleet:
resuming a shared session` with `why: 'merge conflict'`). Once approved and green again it goes back in the thread of
its post, never in a new one (`slack: pull request back in its thread, its conflicts resolved`), and its session stops
again. A My Woodshed session's watched pull request hears the conflict in place of the pass while it runs; a stopped one
is not resumed.

**A My Woodshed session's pull request is watched**, with or without Slack (`watch` on its `slackPending` item), so
the session keeps going until its review and suites pass:

- **What it hears.** Each verdict asking for changes and each failed or skipped suite, as a shared session does, and
  once the gates pass on a head commit, a note (once per commit) to read the review's notes, fix what is real, see any
  other check in `gh pr checks` through, say what passed and stop. A suite whose path filters leave the change out is
  named as not run. Where a shared session would post a `Needs a human:` comment, it asks its owner at its terminal.
  Nothing is posted to Slack or written on GitHub.
- **Which pull request.** Only on a session whose statusd types only into a running agent when asked
  (`agentOnlySend` in its status; an older image's is not watched: `fleet: pull request not watched, the session's
  image types into its pane unchecked`). Only its owner's: one they opened, or one the console's App opened (a session that pushes
  as the App) from the branch the console made for the session at its start (`madeBranch`: `woodshed/<owner>-<id>` or
  `woodshed/<issue>-<id>`, not an existing branch it was started on, nor whatever it has checked out since; while the App's login is not read yet, such a pull request is decided a minute
  later), in the repo itself and not a fork, after the session started (`slack:
  someone else's pull request, not watched`). Never a review-only session's, nor one on another repo than its
  project's (`fleet: pull request on another repo than the session's project, not watched`, as for a session whose
  project left the list). Each watch is its session's own: two sessions on one pull request are each told, and a shared
  session's post on it still goes out.
- **How long.** While the session runs, so a fix pushed after the approval is followed to its own verdict. It ends when
  the pull request closes, the session stops (nothing resumes a My Woodshed session but its owner), its project leaves
  the console or its repo is another now (a default project replaced; each watch keeps its `repo`), the week runs out
  (passed or not; checked again after GitHub's reads, before the session is told, as is the head commit: a push
  during the reads makes them the old commit's, and nothing is said of it), or the project file has no review or
  suite (`slack: pull request no longer waiting` with why). A watch that ran out is not started again by the session
  coming back to its pull request (`watchesExpired` in `state.json`, by session, kept until the session leaves the
  list). A close during the reads ends the watch too.
- **While the session is elsewhere.** While it reports another pull request or none (a branch with none, or statusd's
  lookup failing), the watch waits, keeping what it told, and goes on once the session is back; it still ends if the
  pull request closes meanwhile.
- **Resume and delivery.** A resumed session's watch starts again, its week over, and its new run is told where the
  pull request stands. A stopping session hears nothing, and one claude is not open in (read again from statusd just before typing in, with
  the pull request it reports, and the pull request read again from GitHub to be still open on the same commit, and statusd checks the pane once more as it types, `agentOnly`, so a closed claude's
  shell never gets the text) is told at the next check
  (each minute, even while webhooks flow) rather than held, so nothing is typed in at a later Resume.

The console learns of the pull request from the session's status (`prUrl`),
reads it and its checks from GitHub with the App's token
(`console/prAnnouncer.mjs`, the gates in `console/pullGates.mjs`), and posts with
`chat.postMessage` as the bot whose token is `slack-bot-token`. The token is
console only, like the App key: a session never sees it.

### Setting it up: the Slack card

Console settings has one **Slack** group for all of it, a row each for the bot, pull requests and questions
(`public/consoleSettings.js`, its server side
`console/slackSetup.mjs`). Not set up, it is one line that says what Slack does and has **Set up Slack**, which opens a dialog
(`public/slackSetup.js`). Where the program embedding the console offers an install of its own (`slackInstall`,
"Embedding the console"), the dialog first asks which way to connect; otherwise it opens on the own app's steps:

1. **Create the app from this manifest**: the console makes a Slack app manifest (`slackManifest`) with the bot's
   scopes (`app_mentions:read`, `channels:history`, `channels:read`, `chat:write`, `commands`, `files:read`, `groups:read`,
   `reactions:write`, `users:read`, `users:read.email`; `commands` is the "Add to Woodshed todos" message shortcut's
   ("Todos from Slack" below); the `channels:history` scope lets a question read the thread it was
   asked in, and an app made before it is reinstalled with it: until then the console logs `slack: call refused`
   with `missing_scope` and `asks: thread not read`, and answers from the mention alone; `files:read` lets it pass on the
   thread's pictures, and without it each logs `asks: picture not fetched` with `Slack sent a page, not the file`), the Messages tab the assignee's direct messages need, and this console's events Request URL
   with the `app_mention` bot event, which is its interactivity Request URL too, for the shortcut. The URL is the embedding program's (`slackEventsUrl`), else the provider's: the
   webhooks Lambda's function URL at `/slack` on AWS, the local receiver's `WOODSHED_LOCAL_WEBHOOK_URL` at `/slack`.
   With neither the manifest has no events, and the dialog says where the address comes from. Paste it at
   api.slack.com/apps, Create New App, From a manifest.
2. **The Bot User OAuth Token** (`xoxb-…`, OAuth & Permissions, after Install to Workspace). The dialog checks it with
   Slack's `auth.test` as soon as it is pasted, and shows its workspace and bot, and any scope the app lacks (from
   Slack's `x-oauth-scopes`); the save checks it again before anything is kept.
3. **The Signing Secret** (Basic Information, App Credentials), for questions only: pull requests are posted without
   it.
4. **The channel for pull requests**, from the channel picker (below).

**Save and connect** (`POST /api/console-settings/slack`, `{"botToken", "signingSecret", "channel"}`, each optional)
writes the same `slack-bot-token` and `slack-signing-secret` the Secrets page used to, so what reads them (this file,
the webhooks Lambda, the local receiver) is unchanged, and the Secrets page no longer lists them: a line there points
to the card. A token Slack refuses, or a value of the wrong shape, keeps nothing. Neither value is ever sent back:
`GET /api/console-settings/slack` answers who the bot is (kept in `state.json` under `slackBot` until the secret
changes), whether the signing secret is set, the channel, the events URL, the manifest and the install option. The
console logs `slack: keys saved` with the workspace, the bot and which fields changed (never a value), and `slack:
call refused` for `auth.test` with Slack's error.

Connected, the card has a row each:

- **Bot**: the bot, its workspace, how it was connected (your own app, or installed with the program's option) and who
  set it when, and a scope the app lacks. **Replace keys** opens the dialog at the own app's steps with the manifest
  folded away and both fields empty: a field left empty keeps its value. A console connected through the program's
  install has **Reinstall** instead. A saved token Slack refuses shows as **Token refused**, with Slack's error.
  What the card says of the saved token is kept until the token changes, and an app reinstalled with new scopes keeps
  its token: **Check again**, next to a missing scope or a refused token, asks Slack about it now and reads the
  channel list again (`POST /api/console-settings/slack/recheck`, `slack: saved token checked again`).
- **Pull requests**: the channel, which the closed row names; opened, the picker again with **Save channel** and
  **No channel** (closing the row cancels a pick), and under **Limits** the two waits before a
  post (the review and suites, and the QA check; the table below).
- **Questions**, only where the console answers them at all (a Slack bot and a session API): the switch that was on
  the Webhooks card (`POST /api/console-settings/webhooks` with `source: "slack"`), when the bot was last mentioned
  (from the Webhook events log), a note while no signing secret is saved, and **Limits** for the questions' own
  (below, "Questions from Slack").
- **Disconnect Slack**, in the Bot row behind a typed `slack`, deletes both secrets (`POST /api/console-settings/slack/disconnect`;
  `slack: disconnected`). It is offered only where the secret store makes a secret on its first write
  (`createsOnWrite`, providers/README.md), as the local store does: a store whose secrets its infrastructure made, as
  Terraform makes AWS's, would be left without the one the webhooks Lambda reads, so there the keys are replaced
  instead.

**The channel picker**, in the dialog, on Change channel and on a repo's Settings (below), lists the workspace's
channels that are not archived (`GET /api/console-settings/slack/channels?q=`, Slack's `conversations.list` with
`public_channel,private_channel`), the bot's first, searchable by name, each saying whether the bot is in it. Like the
member search on People, it reads at most two pages of 1,000 and keeps the list a minute, searching it in the console
(`slack: channel list read`). In the dialog, before the token is saved, it lists with the pasted one (`POST` with
`{"q", "botToken"}`: a token never goes in a URL). It needs the `channels:read` and `groups:read` scopes, which the
manifest asks for. **An app made before them has neither**: Slack answers `missing_scope`, and the picker falls back
to the channel's ID (`C…`, at the bottom of the channel's About tab), with a note to add the two scopes on the app's
OAuth & Permissions page, reinstall it, and Replace keys with its token if Slack issued a new one.

### The decision brief

Approved and green is not yet sent. The post and its brief go out together,
once all of these hold on the head commit:

- The approval's grace period is over: 5 minutes after the session was told of
  the APPROVE, so it reads the review's notes first. With no `review`, there is none.
- The `qa` check finished, with any conclusion (not one whose title starts with
  `Waiting`, as a QA workflow may post before an approval). A pull request
  without the `qa` label never runs QA, so it does not wait. One whose QA has not
  finished 30 minutes after it was first seen approved and green (a number on
  the Console settings page) goes out with `QA: not run`. With no `qa`, the brief
  says `QA not run (not configured)`.

It leads with what to do, then what to look at, in short sections a blank line
apart (`console/decisionBrief.mjs`):

```
Add GTM - https://github.com/…/pull/7 - 🟡 Medium risk     ← the post
  👉 Please confirm before merging                          ← its thread

  Decisions
  • Kept the 30 s timeout rather than 60 s
  • Named the route `shared`

  Risks
  • Public routes added without login

  QA ✅ 5/5 passed · Full brief →
  @assignee this one is yours to decide.
```

A decision or a risk shows only its headline in Slack: its bold lead, or else
its first sentence, whole, without the `path:line` references it opens with
(the PR comment keeps those). With no decisions in the PR body the Decisions section is
left out.

Every part is quoted from what others posted, never worked out by the console;
a signal that is missing is said to be missing:

- **Merge risk** is the title of the `mergeRisk` check the review's workflow
  posts, `Low|Medium|High: <reason>`. Any
  workflow can post a check by that name, so it counts only when it is on the
  pull request's head commit, from GitHub Actions' app, and the run it links is
  one GitHub says is the `review.workflow` on that same commit. GitHub points
  the `details_url` of a check posted with `GITHUB_TOKEN` at the check itself,
  so the run is read from the summary's `Set by the AI review ([run](…))` (one
  `actions/runs/<id>` read), so a link to another pull request's review does
  not pass. An older commit's tier does not count. Without one, as on a pull
  request reviewed before the check existed, the line is
  `⚪ Risk not posted` on the post and the session's own `Risk:` line from the
  PR body in the thread (`Self-assessed risk`), which `prompt.md` asks for. A
  repo with no `mergeRisk` gets no risk tag on the post, and no merge risk
  section in the brief.
- **QA** is the `qa` check's own verdict and counts, and the first
  thing its PR comment (by `qa.author`, starting with `qa.heading`) lists as untested.
- **Risk areas** are the review comment's `What you accept by merging`, then its
  `Not tested: check before merging` as `Not tested: …`, each by the one line of
  its folded item (or a repo's own review's
  `Risk areas to eyeball manually`), from `review.commentAuthor`'s comment that folds
  the review under the heading's words, from the run whose review approved.
- **Decisions** are the PR body's `## Decisions`, those naming a file a risk
  area names first.
- **The ask**, first, is `Can be merged without further review!` only when
  Merge risk is Low, QA passed and every check on the head commit is green;
  otherwise `Please confirm before merging`, or `Please look before merging`
  with no decisions listed. It is a suggestion: nothing merges by itself unless
  the project file turns on `pullRequests.autoMerge` (below).

Auto-merge (`pullRequests.autoMerge`, off unless `enabled`) has the console
merge a pull request itself, but only one a shared session opened, since the
console follows those to their Slack post. A pull request someone opens by hand,
or one from a My Woodshed session, is never merged by the console. It merges
once the pull request is approved, every suite is green, no other
check is failing, QA has passed (when QA is configured), and the trusted
merge-risk tier is one of `tiers`. Every changed file, with a rename's old path,
must be within `paths` when it is set, and none may be in `holdPaths` (by
default `.github/`, `.woodshed/`, `.claude/` and every `CLAUDE.md`, `AGENTS.md`
and `SKILL.md`: what a pull request could use to vouch for itself). It holds a
pull request that deletes a test file, adds a skipped or focused test
(`.skip`, `.only`, `.fixme`, `xit`), or removes more assertion lines
(`expect(`, `assert(`, `assert.equal(`) than it adds. That test check is a heuristic read of the diff, not of what the tests
do: it can miss a test weakened another way (an assertion loosened, a test
emptied), and it holds a pull request that moves assertions into a helper. A
commit status failing (GitHub's `unstable`) holds it for good; a pending one,
or a merge state GitHub has not worked out yet, is decided again as for a check
still running. QA's `Not covered: nothing to test` counts
as passed only when every
changed file is within `qaSkipPaths` (by default `paths`). A path rule is a
directory (`docs/`), a prefix (`src/gen*`), a glob as in a workflow's `paths`
(`**/*.test.ts`), or an exact path.
A branch from a fork, or from a deleted one, is never merged, nor a pull
request into any branch but the default one. Where
`pullRequests.runsOn` is set, only that console merges, matched by its App and,
after a slash, its name. Like the Slack post it follows, it needs the project's
Slack channel. When the only thing holding it is a check still running, the
pull request is posted once and then decided again every 5 minutes, for 3
hours at most, until the checks finish. It enqueues at the reviewed head
where the base branch has a merge queue, else squash-merges; a push since the
brief read makes GitHub refuse, not merge the wrong commit. Its Slack post then
gets a `:merge:` reaction (✅ in a workspace without that emoji) and a line in its thread (`🤖 Merged as …` or `🤖 Added to the merge
queue …`). It logs `auto-merge: merged` / `enqueued`, or `auto-merge: held`
with the reason.

The reply in the thread is best effort: a brief Slack refuses leaves the post
as it is, and the post is not made again (`slack: decision brief not replied`).
Slack lists every risk area and decision, each as its headline.
The full brief is one PR comment, headed `## 🧭 Decision brief`: every
decision, a link to the body's `## Proof`, QA's covered and not covered, every
risk area and the Merge risk reasons. The console edits the comment it left
before rather than adding another, and the Slack brief links to it. The
session's assignee is mentioned in the post's thread after it, with no direct
message: the thread is enough, and a DM is kept for a decision the session is
waiting on ("Messages to the assignee")
(`<@member> this one is yours to decide.`, as plain `text`, since Slack
documents mentions for it and not for `markdown_text`). An unassigned session,
an assignee with no Slack link, or a private session gets the channel only.

Text quoted from GitHub is made plain as the assignee messages make titles
plain: angle brackets become look-alikes, `](` is split and `@` gets a
zero-width space, so nothing in it can become a Slack link or mention. The PR
comment puts the same space after each `@`, so a quote notifies nobody.

To turn it on, use the Slack card's Set up Slack (above), and invite the bot to the channel (`/invite @<bot>`). The
channel is kept in `state.json` (`settings.slackChannel`), and none turns the posts off. A repo can have a channel of
its own on its Settings page (below). The token and the channel are read for each post, so neither needs a restart.

### A channel for each project

A project can have a channel of its own: the **Slack** card on its repo's
Settings page (Console settings → Repos → **Settings**,
`/console-settings/repos/<project>#slack`), for the installation's repos and the ones
added there alike. The Repos card's row says where its pull requests go
(`PRs to C…`, or the console's channel) and links there. The card says what
the channel is for and where the next post goes, and Clear sends the repo's
pull requests back to the console's channel; with no Slack (no secret store)
it says so and its field is off. It reads the channel with the page's view
(`slack`: `channel`, `consoleChannel`, `canPost`) and saves it with
`POST /api/console-settings/projects/slack-channel` with
`{"name", "channel"}` (admins only, checked as the Slack card's channel is: a
channel ID, never a name). It is kept in `state.json` under
`settings.projectSlackChannels`, by project name, and removing an added repo
drops it. A project's pull requests and their decision briefs go to its own
channel when it has one, and to the Slack card's channel otherwise. Its channel is picked with the same channel
picker as the Slack card's, falling back to the ID where the app lacks `channels:read` and `groups:read`. A project
with neither has its pull requests left untracked, as every pull request was
with no channel, and tracked once a channel is set; one tracked before its
channel was cleared is still read, so it is dropped when it closes, and waits
for a channel until it gives up (`slack: ready, but its project has no channel
now`, then `no Slack channel`). The channel is
chosen once for each post, just before it, so the brief and the mention land
in that post's thread, and where the post went is kept on the session
(`slackPost`: its `channel` and `ts`), so a later change to the setting moves
only the posts after it. The console logs `slack: pull request channel chosen`
with the `project` and `channel: 'project'` or `'console'` for each post, and
`slack: project channel changed` with who changed it. Invite the bot to each
channel. Questions from Slack are not part of this: they are answered in the
thread they were asked in, on the default project.

## Who is who on Slack

The console messages people directly (below, "Messages to the assignee"), so
it keeps which Slack user each GitHub handle is, in `state.json` under
`slackAccounts` (`console/slackPeople.mjs`). It is apart from the per-person
settings, so Remove My Woodshed keeps it.

- **Automatically.** When someone signs in, the console looks their email up on
  Slack (`users.lookupByEmail`): the verified emails GitHub lets it read, else
  the public one on their profile. At most once a day for each person. Most
  accounts use the team's own email domain; anyone else, or anyone whose email
  is private, is linked by hand. A bot or a deactivated
  account counts as no match. Only members are matched. A missing scope or no match leaves the person
  "Not linked" and never stops the sign-in.
- **By hand.** On the People page an admin can link or change anyone's Slack
  user with a member ID (a Slack profile's "Copy member ID") or an `@handle`,
  checked with Slack. A link set by hand is never overwritten by the automatic
  match; saving it empty takes it away.
- **Confirmed.** A link matched by email is a guess from Slack's email, so it is
  not confirmed until the person says it is them, on My settings' Slack row (Yes,
  this is me), or an admin presses Confirm beside it on People. A link set by
  hand is confirmed already. Only a confirmed link runs that person's questions
  from Slack on their own Claude ("Questions from Slack"). A confirmation lasts
  while the daily match finds the same Slack user; another one starts
  unconfirmed. Not me on My settings takes the link away and keeps that Slack
  user from being matched to the person again. The console logs `slackPeople:
  link confirmed` with `by` and `self`, `link turned down by its person` and
  `match turned down before, not linked`.
- **GitHub's side.** To read the verified emails the GitHub App needs the
  **Email addresses** account permission, read-only (the App's settings,
  Permissions & events, Account permissions). Without it the console can only
  use the email a person made public on their profile, and the rest are linked
  by hand. Each person may be asked to accept the new permission when they next
  sign in.
- **To turn it on,** add the `users:read.email` bot scope: the Slack app's
  **OAuth & Permissions** page, Bot Token Scopes, then **Reinstall to
  Workspace** (Slack shows the banner once a scope is added). Reinstalling keeps
  the bot token's value unless Slack issues a new one: Replace keys on the Slack
  card with the page's Bot User OAuth Token if it changed. Without the scope, the console logs `slack: call refused` with
  `missing_scope` for `users.lookupByEmail` and people stay "Not linked".

For code that needs a person's Slack user, `slackUserFor(login)` on
`createSlackPeople` gives the ID, or null.

## Messages to the assignee

The person a shared session is assigned to gets a direct message from the bot
(`console/assigneePings.mjs`), at three moments only, all needing them before the
pull request can be done:

- **Needs you:** the session stopped to ask something (claude's state turned
  `needs-you`). Once each time it starts asking: a session still asking on the
  next read is not messaged again, and finishing a turn is not a question.
- **Needs a human:** the session left a comment that opens with
  `Needs a human:` on its issue or pull request, as its prompt and the review
  and CI feedback ask when it cannot go on. The webhooks handler (the
  Lambda, or the local provider's receiver) passes on each such comment with
  its author, and the console keeps only one from its own App, `<slug>[bot]`
  as GitHub names it (`console/appIdentity.mjs`), since that is how a session
  comments and anyone could type the words. It messages the assignee once for
  each comment, with its link. The console's own comment for a pull request that gave up is not
  one: that has its own message, below.
- **Its pull request gave up:** it was not approved with green checks in time,
  so it was not posted to the channel. The message says the review verdict and
  the suite, as the GitHub comment the console leaves there does.

A pull request that is ready is not one of them: its brief and the mention are
in the thread of its channel post ("The decision brief", above).

Each message has the session's link. An assignee with no Slack link on People,
an unassigned session and a private one get nothing new: the console logs
`pings: skipped, the assignee has no Slack link` and posts nothing to the
channel. The message goes by `chat.postMessage` to the member ID, which needs
only the `chat:write` scope the channel posts use; it lands in the bot's own
conversation with the person, so the Slack app's **App Home** page needs
**Messages Tab** on for people to read it there.

## Questions from Slack

Mention the bot in any channel it is in, with a question after the mention.
Any full member of the workspace in that channel can ask; there is no
write-access check, since an ask session changes nothing. The console looks each
asker up with `users.info` and refuses, in the thread, a guest, a bot, a
deactivated account, someone from another organization in a shared channel, and
anyone Slack will not say anything about.

1. The Lambda's `/slack` path checks Slack's signature (the
   `slack-signing-secret`, and a timestamp under five minutes old) and queues the
   mention. A bot's message, an edit, or someone from another workspace in a
   shared channel is dropped there.
2. The console (`console/asks.mjs`) adds 👀, replies in the thread with a link
   to the session that says only the person who asked can open it, and starts an **ask** session: kind `ask`, with
   no owner, on the Claude of the person who asked (below), and seen in the console by them alone (below, "Who sees a
   question"). It takes none of the shared slots: up to 3 run at
   once, apart from them ("Questions running at once" on the Console settings
   page).
3. The session checks out the default branch detached, with no databases, no Redis and no
   app. Its GitHub token reads only (contents, pull requests and issues), and
   it gets no repo settings, and the install secrets are unset before claude starts.
   `session/ask.md` tells claude to read the code, link each claim to it at the
   commit it read, and post the answer with `session/answer.sh`, which goes
   through the session API's `POST /answer` to the thread. When the person who mentioned it asked for an issue in that
   message, it searches for an open one first, then runs `session/issue.sh`, which goes through `POST /issues`: the
   console opens the issue with its App (the session's token never writes). Only for someone linked on People whose GitHub login writes to that repo, only on the console's own repos,
   labels the repo already has. The console posts the issue's link in the thread; a refusal's reason is told to the session.
4. Another mention in the same thread is typed into that session, or resumes it
   with its conversation once it has stopped. A mention in a new thread is a new
   question.
5. **Pictures** (png, jpeg, gif, webp, up to 10 MB each) that full members posted in the thread, the question's own
   included (a plain message's `files` or a `file_share`), reach the session as files. The console downloads them with
   the bot token (the `files:read` scope), only from `files.slack.com` and following no redirect elsewhere, so the
   session never holds the token. One downloads at a time across the console, read no further than 10 MB, and goes to
   disk before the next, so a thread of many pictures never sits in the console's memory. A new question's go in as its
   attachments (`console/attachments.mjs`): the ask's start (`runAsk` in `session/entrypoint.sh`) fetches them into
   `/tmp/uploads` and lists them under the question. A follow-up's go to a running session through statusd's `POST
   /upload`, named in the message typed in (past what one message holds, the rest are summed up in a line), and are
   kept by the console too, so a Resume puts each back at the same path; a stopped session keeps them for the start its
   follow-up resumes, and one still starting or stopping gets none. Each is handed over once, however many the thread
   has. One that could not be fetched or handed over is logged (`asks: picture not fetched`, `asks: picture not
   handed to the session`) and counted in the message, so the session says it did not see it. They go when the kept
   session is cleaned up, or when a question fails or stops without being kept. Other files (videos, documents) are
   not passed on.
6. It stops after 5 minutes without working, so soon after it answers, or 2
   hours in all. Both are under the Slack card's Questions row, behind Limits,
   apart from the shared sessions' limits. One that failed, or stopped
   before posting any answer, says so in the thread. A stopped one is kept 7 days
   for follow-ups (the "no pull request" number on the Console settings page).

A follow-up has to mention the bot too: the app reads mentions only
(`app_mention`), not every message in a channel.

**Whose Claude a question runs on.** The person who first mentioned the bot in
the thread is its asker, and follow-ups from anyone else in it run in the same
session, so on the asker's Claude too, a resume included. A question whose
session never started (it failed before claude ran, keeping no conversation)
is not resumed: the next mention in its thread starts a new session, whose
asker is whoever made that mention. At each launch (a resume too) the fleet
maps the asker's Slack user to their GitHub login through People's Slack link
(`slackPeople.mjs`, `onlyLoginFor`), records it as the session's `askerLogin`,
checks it as a label's starter is checked (the handle is still that account's,
and has Sessions from GitHub on People), then runs the question on their plan
when their switch **Also use it for shared sessions I start** is on and a
token is saved. The proxy and the session API's `/settings` accept an ask's
plan only when it is that `askerLogin`, which nothing but the fleet sets. The
console logs `fleet: whose Claude the session runs on` with `plan` and
`asker`. Otherwise it runs on the team key, and with no team key it does not
start. The session's card says why: the asker's Slack is not linked on People
(or is linked to two GitHub handles, which counts as none), their link matched
by email is not confirmed yet, they may not start
sessions from GitHub, they saved no token, or their switch is off. The thread,
which the whole channel reads, gives every fix and a link to the session's page, for the person who asked, but names
nobody's link or settings. The session asks
`/settings` for the plan alone (`fetchStarterPlan` in `runAsk`), and its log
says `claude runs on a Claude plan, through the console`. Naming a session
still runs on the team key.

**Who sees a question.** In the console a question is its asker's alone, as a private session is its owner's, admins
included: the rail (on Mine, with its own **Slack** tag), its page, its terminal, Chat and app, and the command line's `woodshed session`
routes list and open it for whoever its `openTo` names (`canSee` in `sessions.mjs`, through `canOpen` in
`server.mjs`), and answer anyone else as for an id that does not exist. Its card can say which of the asker's Claude
settings is missing, which is theirs to read. It stays a session with no `owner`: it is not a My Woodshed session, and
never gets the asker's token, Claude home or databases. Its container is a shared session's, with the checkout and a
terminal, so opening it also needs Sessions from GitHub on People, as any shared session does. `openTo` is set as the
question is made (`fleet: session created` with `asker`), so one waiting in its line or starting is theirs already,
and only once: the first time People links the asker's Slack account to a GitHub login through a confirmed link. A
link not confirmed, which runs the question on nobody's plan, opens it to nobody either: it may point at someone else. It is kept apart from
`askerLogin`, which each launch maps again for the plan, so a Slack link an admin moves to another account later never
hands that account the earlier conversation (`fleet: the asker's link names another account now, the question stays
with the first`). Such a question that cannot start keeps the new account's login and the missing setting off its
card, which says only the sentence the Slack thread gets; `fleet: session not started, no Claude to run on` logs them,
with `asker` and `openTo`. An asker not linked (or not confirmed) when it was made gets it at the launch that first
links them; until then, and when the mapping failed, nobody opens it in the console, and the console's log and the Slack thread say what
it did. Everyone in the thread still asks and follows up there, exactly as before; the thread's messages say whose the
page is, so nobody else is sent to a page that refuses them. A console with no sign-in tells nobody apart, and shows
every question to everyone. A question made before `openTo` was kept opens to the `askerLogin` it ran on, until its
next launch sets `openTo`.

A link spends someone's plan only once it is confirmed ("Who is who on Slack"): an
admin's link by hand is, and one matched by email is after its person says Yes on
My settings → Slack or an admin presses Confirm on People. Slack can give a work
email to someone new while the old holder keeps it on GitHub, and the match would
then point at the wrong person. A question through a link not confirmed runs on
the team key and is recorded as nobody's (`asker-unconfirmed` on its card when
there is no team key): the console logs `fleet: the asker's Slack link is not
confirmed, the team key it is`. The proxy checks the link again at each call: a
follow-up in a running question whose link an admin removed or changed since is
refused (`anthropicProxy: refused, the asker's Slack link changed since the
question started`), and the thread's next new question starts on the link as it
is then.

To turn it on, on the same Slack app as the pull request posts: Set up Slack on the Slack card (above, "Setting it up:
the Slack card"). An app made from its manifest already has the scopes (`app_mentions:read`, `channels:history`, `chat:write`, `files:read`,
`reactions:write`, `users:read` and `users:read.email` for questions) and Event Subscriptions with this console's
Request URL (on AWS, the `slack_events_url` Terraform output; Slack checks it at once) and the bot event
`app_mention`; paste its **Signing Secret** in the dialog's third step. An app made by hand needs the same, then
Replace keys with its signing secret. Invite the bot to the channels where people should ask.

### Todos from Slack

Slack is where follow-ups come up, so a todo (`## Todos`) can be added there and its thread hears what became of it
(`console/todos/slack.mjs`). It needs the bot token alone: no session API, and no session starts.

- **`@woodshed todo …`** in any channel the bot is in. A mention whose text starts with `todo`, `add a todo` or `remind
  me to` adds a todo instead of asking a question (`webhookDispatch.mjs` hands it to `todos/slack.mjs`, never to
  `asks.mjs`). The title is the text after the command, or the thread's first message when there is none; Slack's
  markup is read back into words (`titleFromSlack`). The owner is the asker's GitHub login, through the Slack link on
  People, which must be confirmed, as for whose Claude a question spends (`slackPeople.mjs`, `askerFor`); `for @login`
  or `for @slack-user` gives it to that person (a Slack user by their confirmed link); there are no team todos. Each
  owner must be on People, and the asker and whoever it is for must have Todos on (My settings, Display;
  `viewPrefs.todosOn`, passed in as `todosOn`): otherwise the reply is the routes' own words, `Todos are off for you:
  turn them on in My settings` or `@x has Todos off: they turn them on in My settings`, the shortcut's too. The todo links the thread, by `chat.getPermalink` (else a link built from the bot's
  workspace), with `source: {kind: 'slack', url}`, and the bot replies in the thread: `Added to @x's todos: <title>`,
  with a link that opens the console's Todos drawer on it (`<console>/?todo=<id>`). Someone who is not a full member of the workspace gets the
  sentence a question gets; someone not linked is told to have their Slack linked on People.
- **"Add to Woodshed todos"**, a message shortcut on any message (the `commands` scope, and Interactivity with the same
  Request URL as the events: the receiver tells a form post from an event). The Lambda, and the local receiver that
  runs its handler, check it with the signing secret, answer Slack an empty 200 within its three seconds, and queue it
  as `{source: 'slack', type: 'shortcut'}` (`toSlackInteraction`, callback id `woodshed_todo`, only this workspace's
  people). The todo is the asker's, links the message, and is titled by the message's first line. The answer is a line
  only the asker sees, through the shortcut's `response_url` (`hooks.slack.com` only), else `chat.postEphemeral`. An
  app made before the shortcut has neither: add the `commands` scope, a message shortcut with callback id
  `woodshed_todo` and Interactivity with the events Request URL, then reinstall it (the Slack card lists `commands` as
  missing until then). A program that embeds the console with its own `slackEventsUrl` must take the form posts there
  too.
- **Back in the thread.** For a todo whose source (while the todo still links it, so a removed link is never posted to), else its first Slack link, is a thread in the bot's own workspace
  (the domain `auth.test` gives), the bot replies when it is handed over (`@a handed <title> to @b`) and when it is done (`✓ Done. @b finished <title>`, or the console's own reason, such as its pull
  request merged). Only the title goes to the channel, never the notes or a hand-over's note. This holds for any todo
  with such a link, a private one added on the console included: its title is posted to that thread, where its link
  points, so a todo whose title should not be read there is better left without one. A todo linked to another
  workspace is never posted about. Whoever a todo is handed to gets a direct message with the note, the thread's link
  (own workspace only) and the todo's, only when People links them to a Slack user by a confirmed link that is theirs
  alone (`slackUserFor`, checked back with `askerFor`): an email match nobody confirmed may be someone the work email
  went to since. Owners are kept in People's spelling of the login (`spellingOf`), so a lowercase Slack link or a
  typed `@Login` names the todo's person as they sign in. A todo is marked handled as it is added, before Slack is told,
  so a reply Slack fails on never adds it twice; the events log keeps a todo event without its text.
  Each event is handled once (`state.json`'s `slackTodoEvents`); Slack's switch on Console settings drops these as it
  drops questions.

The console logs `webhooks: Slack todo received`, then `asks: todo added from Slack` with the todo's id, who added it,
its owner and `from` (`mention` or `shortcut`), or `asks: todo refused` with `why`, and never the message's text. Back
in the thread: `todoSlack: replied in the thread` with `what` (`handed over`, `done`), `todoSlack: new owner told`,
`todoSlack: not posted` with Slack's error, `todoSlack: not posted, the thread is not in this console's workspace`,
`todoSlack: no direct message, the new owner has no confirmed Slack link`, and `todoSlack: the bot's workspace not read`. The
Lambda logs `webhooks: Slack shortcut queued` or `webhooks: Slack interaction ignored`.

## QA sessions

A project whose file says `pullRequests.qa.runner: woodshed` runs its QA here rather than in its CI
(docs/reference.md, "QA in a Woodshed session"):

1. The webhooks pass every label on a pull request to the fleet (`handleQaLabel`), which reads the project file from
   the default branch and drops any label that is not its QA label, without an entry in the events log. A label whose
   webhook was lost is found by the GitHub poll (`pollQaLabels`, every `FALLBACK_POLL_SECONDS` while webhooks arrive),
   which starts QA as a review approving the pull request does: on the head commit once the review approves it, and
   never on a commit a QA session already ran or runs on (`fleet: QA label seen by the poll`).
2. The person who added it needs write access and sessions from GitHub, as for the console's own label. A QA session
   already running on the pull request, or a closed pull request, starts nothing. With a review gate, a pull request
   whose head the review has not approved gets a neutral `Waiting` QA check instead, and a submitted review
   (`qaAfterReview`, from the webhooks' `review submitted`) starts QA on a labelled pull request once the review
   approves its head, as whoever added the label (the issue events' last `labeled`), once for each commit.
   With `qa.autoLabel` the console adds the label itself when a same-repo pull request opens or is marked ready
   (`qaAutoLabel`); a label its own App added stands for the pull request's author, on the team key when the author
   fails the checks above. When the author is the console's own App (a pull request one of its sessions opened), the
   review and QA stand for the person who started that session instead, so they run on that person's plan
   (`fleet: pull request opened by a session, run as its starter`).
3. The fleet starts a `pr` session with a `qa` field (base branch, head commit, heading, comment): `SESSION_MODE=qa`,
   `PR` and `QA_BASE` in its environment, its own databases, and the read-only GitHub token an ask session gets. It
   posts the QA comment saying it is running.
4. `session/qa.sh` runs in the session's terminal, and statusd reports the session working until it is done. Its
   tests drive Playwright's MCP with `recordVideo` on, behind `session/qaBrowser.mjs`, which closes the browser when
   claude ends so Playwright writes each page's video whole. Once the browser's processes are gone it sends each video (up to 5, 25 MB each,
   WebM only, one at a time) to `POST /qa-video` and a still from the first one's last second (Playwright's own ffmpeg,
   PNG) to `POST /qa-poster`, then each test case's screenshots (`.qa/screenshots/TC-N-FAILED.png` and `TC-N-final.png`,
   an edge case's `EC-N-…`; up to 16, 2 MB each, PNG only, in the report's order, no link) to
   `POST /qa-screenshot?name=TC-N-final`, which the fleet keeps through `qaRecordings.mjs` (`qaVideo`, `qaPoster`,
   `qaScreenshot`, a screenshot as a still of its own) for 14 days, then the verdict, the report, the commit it tested and the cost to `POST /qa-report` (`qaSessions.mjs` checks it),
   once. A run log (`shared/qa/runLog.mjs`) goes to `POST /qa-log` after each pass and before the report, the latest
   replacing the last, so a run stopped before its report still leaves why. It holds the steps the script took and, for each claude
   pass, how it ended, its turns, cost and counts, claude's last words and the tool errors' text, scrubbed by value (the
   session's own secret variables and the install secrets), by pattern, and by a model's second look (`screenLog` in
   `session/qa.sh`, a haiku call that names the lines holding a secret, which are blanked; `the model check for secrets did
   not run` in the log when it could not). A checkpoint taken before the planner and as the tests start skips the model's look
   and says so. It is the run's own output, so it may still quote what the app printed: only an admin, and whoever started the
   run (or owns the session), read it (`fleet: QA run log kept`).

   An ended QA session's page shows it under **Run log** (`GET /api/sessions/<id>/qa-log`, answered 403 to anyone else). A run
   with no report says in its verdict why when a pass ran out of turns, was cut off or hit an error.
5. The fleet writes the report into the QA comment, with each test case's screenshots small at the end of its section
   (`withScreenshots` in `qaSessions.mjs`, at `/qa-poster/<session id>/<secret>.png` as the still is, with no sign-in),
   the still linking to the first video at `/qa/<session id>/video/1` and a link to each
   (on a repo whose project file says `pullRequests.qa.recordings: public`, at `/qa-video/<session id>/<secret>/<n>.webm`,
   which plays with no sign-in: the session got its secret, `qa.share`, when it started, and pages never see it), posts the QA check on the commit tested with the verdict and the
   report (the decision brief reads the report from there, since sessions can comment as the App but not post a
   check), and stops the session with `QA finished: <verdict>`. It pushes nothing and is not kept, so its databases go
   at the next sweep.

## Console settings

The Settings page (`/console-settings`, first under Console in the avatar
menu; its General tab, beside the Secrets & webhooks tab) holds the numbers above. Only an admin can
open it and change them. It is groups of rows that open in place, as My settings is (`public/settingsRows.js`,
designSystem/components/SettingsRows): **This console** (Woodshed, GitHub webhooks), **Repos**, **Shared sessions**,
**Kept sessions** (Retention, Sessions holding data), **Slack** and **MCP servers**. A closed row says what it is set
to and its status word, several may be open at once, and a link or the search that names a row opens it
(`/console-settings#card-retention`; `#card-projects` opens on Add a repo, and the older `#slack` and `#webhooks`
still land on theirs). Each row of numbers saves its own values together with its Save
button, sending only the ones that changed, with no typed confirm since changing a value back undoes it (the typed
confirm is kept for what cannot be undone: Stalled's fixes below, secrets, a
restore), and the server refuses a value out of its range, keeping none of that
save's. Its closed row says **Defaults**, **Changed**, or **Not saved** while a typed number waits for its Save:

| Row | Setting | Range | Default |
| --- | --- | --- | --- |
| Shared sessions, Running at once | Shared sessions running at once | 1 or more, or unlimited | `WOODSHED_MAX_SESSIONS`, 5 |
| Shared sessions, Running at once | My Woodshed sessions per person | 1 or more, or unlimited | 3 |
| Shared sessions, Timeouts | Pause a session waiting for input after | 0.25 to 24 hours | `WOODSHED_IDLE_HOURS`, 1 |
| Shared sessions, Timeouts | Stop a working session after | 1 to 24 hours | `WOODSHED_LIFETIME_HOURS`, 8 |
| Retention | Delete a merged or closed session after | 0 to 30 days | 3 |
| Retention | Delete a finished session whose PR stays open after | 1 to 90 days | 14 |
| Retention | Delete a paused session with no pull request after | 1 to 60 days | 7 |
| Retention | Paused My Woodshed sessions per person | 1 or more, or unlimited | 20 |
| Retention | Remove a stopped session that saw production data after | 1 to 168 hours | `WOODSHED_PROD_MCP_REMOVE_AFTER_HOURS`, 24 |
| Slack, Pull requests' Limits | Stop waiting for the review and the suite after | 1 to 30 days | 7 |
| Slack, Pull requests' Limits | Wait for the QA check before the brief for at most | 0 to 180 minutes | 30 |
| Slack, Pull requests | Channel | picked from the channel picker (a channel ID where the app cannot list them), or none for no posts; a project with its own channel on its repo's Settings posts there instead | none |
| Slack, Questions' Limits | Questions running at once | 1 to 10 | 3 |
| Slack, Questions' Limits | Stop a question's session when idle for | 1 to 120 minutes | 5 |
| Slack, Questions' Limits | Stop a question's session after | 0.5 to 8 hours | 2 |

The two Sessions limits can be changed for one session alone, on its ⋯ menu's **Pause and stop…**, by whoever has it:
a shared session's assignee (an unassigned one is taken first) or a private session's owner. Anyone else is refused
with 403 (`POST /api/sessions/<id>/limits`, in the same ranges; an empty field goes back to its owner's from My
settings, then the console's). In a session's last 15 minutes before it pauses or stops by itself, its rail card and
pane bar offer **Extend** to that same person, which puts that an hour later each press (`POST
/api/sessions/<id>/extend`); a resume forgets it. The console logs `fleet: session extended` with `why` (`idle` or `lifetime`) and `until`, and `fleet:
session limits changed` with who changed them. A question from Slack has neither.

Slack's limits are in its Pull requests and Questions rows, under Limits, once Slack is set up (above, "Setting it
up: the Slack card"); each saves its own values, as a row of numbers does.

They live in `state.json` under `settings`, and the console reads them each
time it uses one, so a change applies on its next tick with no restart. The
environment values are what a setting is until someone changes it.

The **MCP servers** group, last, has a row for each server sessions get ("MCP servers"
above, under the Anthropic proxy). A server's row opens on its form, with **Save**, **Test** and **Remove**: there is
no Edit button, and closing the row drops what was typed. **Add a server** is the group's last row. A server the
installation's configuration sets is a line with Test alone. Each change applies at once, with no typed confirm, and is logged with who made it.
A header's value is a password field, sent once and never shown again. Where the console cannot lock a session down
the card says why and offers no Production kind.

The **Woodshed** row, first on the page under This console, follows the git clone the console runs from (`console/woodshedUpdate.mjs`;
`WOODSHED_CHECKOUT` names another): at start and every hour, and on **Check now** (`POST
/api/console-settings/updates/check`), it runs `git fetch` on the remote of the branch the clone tracks, and lists the
commits `HEAD` lacks, newest first (30, then how many more), with the count beside Console settings in the avatar menu
and a dot on the avatar, for admins only (`updates` in `/api/me`). **Update to latest** (`POST
/api/console-settings/updates/update`, no typed confirm) is refused while the last check's fetch failed, or while the
clone has commits the branch lacks, and otherwise runs as a checklist on the card: **Pull the new commits**
(`git merge --ff-only`, stopped when tracked files are edited), **Check the new code starts** (the new
`providers/console.mjs` with `WOODSHED_START_CHECK=1`, which loads every module, reads the console's settings and
makes its provider, then exits without listening; 60 seconds at most), **Build the
session image** (only when `session/` or `shared/` changed and sessions run in docker: the new clone's `install.sh` with
`WOODSHED_BUILD_ONLY=1`, `WOODSHED_IMAGE` set to the console's own, `WOODSHED_REPO` the environment's default project's (none on a console that started with no repo, which builds the image with no checkout again: an added repo is never in the image) and the
App's token as `GH_TOKEN`; its output goes to `woodshed-update.log` in the state folder and its last lines to the page),
then **Restart the console**, which exits with code 75 for its supervisor (`supervisorOf`, as the GitHub App setup's
Restart). A failed step puts the clone back on the commit it was on (`git reset --keep`), so the console runs as it
did. New code that passes the start check and still fails after the restart leaves nothing answering: after two
minutes the page says so, with the `git -C <clone> reset --keep <from>` that goes back. Without a supervisor the card shows the commands instead of the button; with no clone (the AWS console image), or
where the program embedding the console passed `woodshedUpdate: false` ("Embedding the console"),
`/api/console-settings/updates` answers 404 and there is no card. `state.json` keeps the last update under
`woodshedUpdate` (from, to, who, when, and whether the image was built), which the card says after the restart. The
console logs `woodshedUpdate: following` with the clone, its branch and remote at start, `woodshedUpdate: checked` with
`behindBy` and `aheadBy`, `check failed`, `update started`, `updated, restarting`, and `update failed` with the step
(`pull`, `starts`, `image`) and whether it went back; the start check logs `console: start check passed`.

The **Repos** group, next, has a row for each repo sessions can start on (the projects above): closed, it says
whether the repo is the default or who added it, its sessions and where its pull requests go; opened, it has its
colour, the link to its own settings page and Remove. **Add a repo**, the group's last row, is a list of the repos the GitHub App may reach and that are not projects yet
(`GET /api/console-settings/projects/repos`: each of the App's installations, `GET /app/installations`, then its repos,
`GET /installation/repositories` with a token narrowed to reading metadata), with an optional name; **Add repo** sends
the pick (`POST /api/console-settings/projects`). Under it, *Not listed?* links each installation's settings on GitHub,
where the repos it may reach are picked (Repository access), and the App's install page for another account; the list
is read again on **List again** and when the tab comes back into view. On a console with no App that runs on its `gh` login (one person's own machine),
the list is every repo that login can push to (`gh api user/repos`, `ghRepoLister`), since sessions push with it, and the
console logs `projects: repos listed` with `via: 'gh'`. With borrowed GitHub access, or when GitHub did not list them,
the field takes `owner/name` typed in (a `github.com`
link works too). The list's last option, **Another repo**, swaps it for that field too (**Choose from the list** goes
back), for a repo the list does not have: the console then checks it as below and says where to give the App access. The console logs `projects: repos listed` with how many, or `projects: repos not listed` with GitHub's error; an installation whose repos GitHub refused is left out, with `projects: an installation's repos not listed`.
Add repo, Remove and a row's Slack channel Save apply on the click, with no typed confirm, since each is undone by doing the other. The console checks the repo first: with the GitHub App it must be able to reach
it (`GET /repos/<repo>/installation`, as the App), and the installation's number is kept with the project when it is not
the console's own. A repo on an account the App is installed on, but not given, is refused with a link to that
installation's settings, to give the App access to it; a repo on an account without the App, with a link to the App's
install page (`https://github.com/apps/<slug>/installations/new`, the slug read from GitHub); on a console with no App (the local provider) `gh` must be able to read it. A repo already a
project, or a name in use, is refused with its reason. The added repos are kept in `state.json` under `addedProjects`
and appended to `WOODSHED_PROJECTS`'s list in the live config (`liveConfig`), so one applies at once, with no
restart, and a project's New session **Project** field shows it to whoever can write to it. On a console that started
with no repo the card says so, and the first repo added is the default (`liveConfig`), until it is removed and the next
one takes its place. No session image holds an added default's checkout, so `liveConfig` marks it `clonedAtStart` and its sessions get `PROJECT_REPO` and clone it at start, like any added repo's (`fleet.mjs`); on the local provider a refusal for its databases names the install that hosts them (`WOODSHED_REPO=<repo> bash install.sh`, `databaseGate.mjs`'s `fix`); until then New session's setup card lists **Add a repo** (`repoNeeded` in `/api/my`), and a start
is refused with `Not started: the console has no repo yet` (`fleet: session refused, the console has no repo yet`).
**Remove**
(`POST /api/console-settings/projects/remove`) takes an added repo off, and is disabled while a session is running on it
or listed to resume (a shared one kept, or any of a person's My Woodshed sessions still on their list), since that session would fall back to the default project's repo. The installation's own projects,
the default among them, are read-only here: they change where `WOODSHED_PROJECTS` is set. Each row, theirs too, has a
Slack channel field for that repo's pull requests ("A channel for each project" under Slack). An added repo is on the
same terms as any other project: My Woodshed sessions, and labels and `/woodshed` comments on its issues (a webhook about
it is no longer dropped), in the default project's session image and databases, with Slack questions staying on the
default project. Its own project file's databases are checked on their own: a repo whose file needs an engine the
installation does not host shows Needs setup on its row, with why and the fix, and Ready otherwise. The
console logs `projects: repo added` and `projects: repo removed` with who did it, and `projects: installation not read`
when GitHub did not answer.

In a console embedded with a `repos` hook (below, "Embedding the console"), the program keeps the list: Add a repo
offers the program's list with its links to give access, **Add repo** and **Remove** go to it (`via: 'host'` in
`projects: repo added` and `removed`), and nothing is written to `addedProjects`. Every project is the program's, and any
but the default can be removed here, on the same terms as above; one added on this page before the program kept the
list stays in `addedProjects` and is removed from it. A program that names each repo itself (`names: false`) gets no
name field. The change applies to the installation at once, until the program builds it again from its own list; the
program's refusal is shown under the field with its link, and a failure that is not a refusal answers `The change failed;
the console log says why`.

`woodshed repo` uses `GET /api/cli/repos` to list, `POST /api/cli/repos` with `{repo, name?}` to add, and
`POST /api/cli/repos/remove` with `{repo}` to remove. Each authenticates the `wsc_` token and refuses any `Origin`
header. The add and remove go through the same project code as the Repos card, including the hosting program's `repos`
hook and the usual settings cleanup on remove. Hosted CLI requests check current membership and role when the host
supplies the `members` hook. Hosted changes require a verified owner role. Other signed-in members see only the
repos they can start sessions on.

Each repo on the card has a row of six colours, its colour on the rail (`public/projectColors.cjs` holds the palette and
the rule, for the server and the pages alike). A pick is saved at once (`POST /api/console-settings/projects/color`,
`{"name", "color"}`), checked against the palette, and refused when another repo has that colour, whose swatch is
disabled. A repo nobody picked a colour for, the installation's own as well as an added one, takes the first colour no
repo has, in the order the repos are listed; a pick pins every repo's colour as it shows then, so the one freed does
not move to another. Past six repos the rest have no colour. The picks are kept in `state.json` under `projectColors`,
and the console logs `projects: colour set` with the project, the colours and who set it. Removing a repo drops its
pick (`projects: colour forgotten`), so a repo added again under that name takes a free colour, not one another repo has
had since.

### Repo settings

Each repo has its own env file values and instructions, in layers (`shared/repoSettings.mjs` says how a session's files
and prompt are made of them): the repo's own (`.woodshed/project.yaml`: each env file's `defaults`, and `rules`), the
installation's (layer 2, set by admins), each person's own (layer 3, in their private sessions only) and the session's
wiring (each env file's `overrides`, the project's `env`, Woodshed's own variables), which no layer before it changes.
`console/repoSettings.mjs` keeps layers 2 and 3 in the console's secret store, one value each:

| Name | Holds |
| --- | --- |
| `repos/<project>/env/<key>` | the installation's lines for one env file of the repo |
| `repos/<project>/instructions` | the installation's instructions for the repo, at most 16 KB |
| `users/<login>/repos/<project>/env/<key>` | one person's own lines for that env file |
| `users/<login>/repos/<project>/instructions` | one person's own instructions for the repo |
| `users/<login>/repos/<project>/files` | one person's own whole files for the repo (My settings, "Your files" above) |

`<key>` is the env file's key in the project file: its `secret`, or one made from its path (`web/.env.local` is
`web-env-local`). Env files that name one secret share its key, and so one value a layer, written to each of their
paths (`api/.env` and `worker/.env` both from `app-env`). A value is at most 64 KB, and is kept only for an env file the repo's project file names (on its
default branch). Instructions that look like a credential (an Anthropic, OpenAI, GitHub, Slack or AWS key, a private
key) are refused: they go into the session's prompt. `state.json` keeps, under `repoSettings.<project>` and
`people.<login>.repos.<project>`, when each was saved, by whom, its size and the names of the keys it sets, never a
value; a record whose secret is gone reads as none and is dropped (`repoSettings: record dropped, its secret is gone`).
On AWS the base box's role makes, reads and deletes `<prefix>/repos/*` itself (`PeoplesAndSessionsOwnSecrets` in
`providers/aws/terraform/baseBox.tf`), so a new env file needs no Terraform.

An admin sets layer 2 on the repo's own page, `/console-settings/repos/<project>` (public/repoSettings.js), which the
**Settings** link on its row of Console settings' Repos card opens. It is groups of rows that open in place, as My
settings is (public/settingsRows.js): **Env files**, **Prompt**, **Sessions from GitHub** and **Slack**; a closed row says
what it holds, and several may be open at once. Each env file of the project file is a row, which says how many keys this
installation sets for it; `?file=<key>` opens one. Open, it shows its key, the repo's `defaults` (read only, with a link to the file on
GitHub), the installation's values (hidden until **Show and edit**, since reading them is logged), the keys the session
sets itself, and a table of which layer wins each key: key names only, never a value. Env files that name one secret
are one row, `app-env → api/.env, worker/.env`, with a note that the values are written to both files; each file's
defaults and overrides are shown under its path where they differ, and the table has a row a file (`LOG_LEVEL in api/.env`)
for a key the files do not agree on. Then the installation's
Instructions, read when their row opens, with the 16 KB count as they are typed; a save that looks like a credential is
refused under the field.
A key saved for an env file the project file no longer names is a row marked **Unused** with **Delete**, which removes everyone's values
for it after a typed confirm. A project file with no env files gets a short how-to in their place: an `envFiles` entry with a `path`
(and `defaults` if any) in a pull request, no `secret` needed, and a row here once it is on the default branch. Then
**Sessions from GitHub**: the label's and the `/woodshed` comments' switches on their rows, and the label's name in a row
that opens (`#github` opens it). Last, the **Slack** group's Pull request channel row ("A channel for each project",
above; `#slack` opens it). The page loads for anyone signed
in; its calls answer 403 to anyone but an admin, and it says so.

Each person sets layer 3 on My settings' repo rows, under **Repos and files** (public/myRepoSettings.js, with the layers drawn by
public/repoLayers.js, which the admin page shares), for each repo they can write to: see "My Woodshed" above. Env
files that share a key are one tab there too (`app-env → api/.env, worker/.env`), and a person's values are written to
each of them.

Repo settings are the only place the console keeps an env file's values: no secret on Secrets & webhooks, Terraform
or the task definition holds them. A value saved by the old start-time copy from a Terraform secret says `copied from
Terraform` in place of who saved it.

**A program's source.** A program that embeds the console may give an env file's installation values from a source of
its own, such as a secret manager (its `envSources` hook, "Embedding the console" above). The file's installation layer
on the repo's page then opens on a switch, **Typed here** or the source's name ("Vault"), with a line saying which is in
use. It opens on the side in use, and picking the other only shows it: turning a source on or off is the program's own
form, on the source's side, which is the program's controls. While the source is on, sessions get its text as layer 2
and the typed values are kept but handed to no session: Typed here says so, and names the typed keys the source does not
set: this installation sets no value for those while the source is on, though the repo's defaults or a person's own
values still may. The row says `From Vault · 3 keys`, the table's Installation column is the
source's keys, and where that layer wins the tag is the source's name. My settings shows the same layer read only,
`From Vault · 3 keys` and the names of its keys, with no typed values and none of the program's controls. A person's own
values, the session's wiring and the instructions are as ever. The console asks the program at each session's start and
keeps none of the text. With no hook, or no source for a file, both pages are what they are without one.

The JSON API:

| Route | Who | Answers |
| --- | --- | --- |
| `GET /api/console-settings/repos/<project>` | admins | the project file's env files, one a key (key, `paths`, and `files`: each path's defaults and wiring, `overrides`, `optional`, `env`; `path`, `defaults` and `wiring` are the first path's), each layer's records, `table` (each key, the layers that set it and the one that `wins`, one row for all the paths where they agree, else one a path with its `path`), `unnamed` (keys saved that the file no longer names), the instructions' records. An env file a program has a source for carries `source`: `{label, on, keys, html?, scripts?}` |
| `GET`, `POST /api/console-settings/repos/<project>/env/<key>` | admins | `{"text"}`, the installation's values; a POST of `{"text": ""}` clears them |
| `POST /api/console-settings/repos/<project>/env/<key>/remove` | admins | deletes the installation's and everyone's values for a key the project file no longer names |
| `GET`, `POST /api/console-settings/repos/<project>/instructions` | admins | `{"text"}` |
| `GET /api/my/repos` | everyone | the repos you can write to, each with the keys and instructions you keep for it, and `defaultProject`, the person's default |
| `GET /api/my/repos/<project>` | writers | the admin view, plus your own records (`personal`); a `source` is `{label, on, keys}` alone |
| `GET`, `POST /api/my/repos/<project>/env/<key>` | writers | `{"text": yours, "installation": the installation's or null}`; a POST saves yours |
| `GET`, `POST /api/my/repos/<project>/instructions` | writers | the same, for the instructions |

Every `/api/my/repos/<project>` route answers 403 to someone who cannot start sessions on the repo (New session's check,
`projectAccess.mjs`), logged `repoSettings: refused, cannot write to the repo`: they keep nothing for it and read
nothing of it. Nobody reads another person's layer, admins included. A write needs the console's origin and
`x-woodshed: 1`, as every write does. The console logs `repoSettings: installation values saved` (`project`, `key`,
`by`, `bytes`, `keys`), `own values saved` (`project`, `key`, `login`, `bytes`), `instructions saved` (`layer`,
`project`, `by`, `bytes`), their `cleared` lines, and `installation values shown` with who read them and where: key
names, sizes and logins, never a value.

A session is handed its own project's values by the session API's `POST /repo-settings`, chosen by its token and never
by what it asks for: `{"project", "envFiles": {"<key>": {"installation", "personal"}}, "instructions": {"installation",
"personal"}, "personalFor"}`, every key the console keeps for the project (null where a layer has none). `personal` is
filled only in a private session, from its owner's names; a shared or QA session gets the installation's alone, an ask session
404, and 503 while the store does not answer. The console logs `repoSettings: handed out` with the session, the project,
the keys each layer gave and whether each has instructions. Where a program gives env files' installation values from
a source of its own ("A program's source" above), `installation` is the source's text for each file it is on for, and
the line also has `fromSource`, those files' keys (and `sourceKeysDropped`, how many keys the program answered that
the console does not know as env files, which no session is handed). The session writes them into its env files and rules
(session/README.md, "What a container does").

The database template's seed (`session/dbAdmin.mjs`, `seedEnvFiles`) writes the env files its databases name from the
default project's installation values the same way, layers 1, 2 and 4 (no one's own lines: the seed is no one's). It
reads them itself, as
`repos/<project>/env/<key>` for the project its entryPoint's `--project` names, never a name a run gives; on AWS its task
role may read that project's `repos/<project>/env/*` and no other repo's (`TheSeedsEnvFiles` in
`providers/aws/terraform/ecs.tf`). A key that two env files name (they share a secret) is read once and written to
both. Its log says `Seed env files read` with where each key came from (`repo settings` or `none`) and the paths that
name it, never a value. The seed reads the store, so it does not see a program's source: for a file whose source is
on it writes the typed values, where any are kept.

**Remove** on the Repos card deletes the repo's installation values and every person's own for it
(`repoSettings: repo forgotten`, with how many), and **Remove My Woodshed** deletes the person's for every repo.

Below the cards, **Sessions holding data** lists, checked again every minute:
- **Stalled**, each with why and its fix behind a typed confirm: a shared
  session stuck starting or stopping for 20 minutes (**Stop it**, **Finish the
  stop**: the task is stopped and the session kept, without the last push);
  databases whose session is deleted but whose drop failed (**Drop again**);
  databases no session has (**Drop**); and a saved conversation no kept
  session has (**Delete**), found by listing `_sessions/` in the homes bucket.
- **Kept**, each stopped shared session still holding its conversation and
  databases: why it stopped, its database name, whether a conversation is
  saved, and when it will be deleted, with **Resume** and **Delete now**.
- The total: database copies on RDS and Mongo, and saved conversations with
  their size in S3 (on the local provider: on Postgres and Mongo, and in the
  homes folder).

My Woodshed sessions never show there, nor the homes they keep under
`<login>/sessions/`: those go only with the session's Remove, Forget it or
Remove My Woodshed.

## Analytics

Console → **Analytics** (`/analytics`, `public/analytics.js`, `analytics.mjs`) is how the team uses Woodshed, for
whoever leads it: admins only, behind a hosting proxy its owners (`GET /api/analytics?days=7|30|90`). Each viewer sees
only the repos they may open themselves (`projectAccess.mjs`, `visible`): a repo they cannot write to on GitHub gives the
page nothing, not its pull requests, its sessions or a link to one. Wherever people sign in (with GitHub, or through a
hosting proxy, whose role says nothing of a repo) GitHub is asked about each repo, the default one included, and its
answer is kept a minute: a write access lost shows within a minute, not at sign-in's hourly recheck. A repo GitHub does
not answer for is left out. It is written for an
engineering manager asking who has taken Woodshed up and who has not, and whether work through it goes as well as
work without it, not for ranking people:

- **Sessions**: work sessions started in the window (My Woodshed and shared ones; reviews, QA runs and questions from
  Slack counted apart), how many members started one, which agents they ran, and a bar a week (a day for 7 days).
  Each figure has an icon and a colour; lists show 25 rows with **Show more** and **Show all**.
- **Pull requests**: those opened in the window on the console's repos, through Woodshed and without it, how many of
  the merged ones went through Woodshed, the median time from opened to merged for each, and the merge risk of each
  kind, with a bar a week of those merged.
- **Pull requests, more**: how many had a person review them (a user other than the author, not a pending or
  dismissed review; one with more than 100 reviews that shows none is "not known", not "no human") and how many models reviewed each (the agents of Woodshed's own review sessions when there were
  any, else the distinct review bots on GitHub), merge risk counted at every level (low, medium, high, not reviewed)
  for each kind, and bars of those opened each day and those merged.
- **By repo**: pull requests for each repo, through Woodshed and without. With more than one repo the **Repo** menu at the top (`?repo=owner/name`, beside Person) narrows the whole page to one: sessions, figures, charts, people and lists; a repo name in this table picks it too.
- **By person**: each member, those who started nothing included, with their sessions, the days they started one, their
  pull requests each way, the share through Woodshed, their time to merge and their high-risk count. Picking a name (here, or in the
  Person menu at the top) shows only their sessions, pull requests, daily opens and repos.
- **Sessions started** and **Pull requests**: the records behind the numbers, newest first, the pull requests filtered by
  through Woodshed, without, medium or high risk, human reviewed or not, with the reviewers, models and coloured lines
  changed (green added, red removed).

A pull request is through Woodshed when a session reported it, or worked on its branch, and it is then that session's
person's, whoever GitHub says opened it (a shared session's opens as the App). One opened by a bot with no session is
left out. Merge risk is the tier the review gave it: the review's `merge risk: <tier>` label, which a review in a
session puts on, read with the search; for the newest 100 with no label, the project file's
`pullRequests.mergeRisk.check` on the head commit, asked 25 at a time (a review that runs as a workflow posts only the
check, and asking every pull request's checks in the search made GitHub answer 502 on a busy repo); else the tier a
review session reported (kept on it as `review.tier`). A label is a person's to change, so nothing gates on it: the
page only reports it. Lines changed are shown quietly, last, as a rough size and never as a measure of anyone's output.

A My Woodshed session is counted, and its pull request listed (GitHub shows it to the repo's writers anyway), but its
title and prompt never are: on the page it is "Private session". Sessions come from the console's list and from
`usageKept` in `state.json`: a record of each session as it leaves the list (Remove, a deleted shared session's last
day), with no prompt and a private one's title left out, kept 180 days. A session that saw production data keeps none:
nothing it held outlives it, and while it is on the list it is counted with no branch, pull request or title. Remove My
Woodshed takes every record of its person's My Woodshed sessions, those removed one by one before included; shared
sessions they started stay, as the team's. A branch is matched only on the repo it was pushed to, so a fork's pull
request on the same branch name is not the session's. Pull requests are read from GitHub's search, each repo once for the widest
window (90 days) that all three windows share, and at most its newest 2,000 of those (GitHub's search answers 1,000 at most, so a
repo with more is read in date ranges, halved until each fits; a window is flagged cut off only when the 2,000 do not reach back
past its start). The saved read is always shown at once, however old, with when the data is as of and a
**Refresh** button (`POST /api/analytics/refresh`, off while a read runs, the page asking again every 3 s until it is done); a view
of a read over an hour old also starts one in the background, as does a pull request closing, merged or not (a pull request webhook, `pullWebhooks: pull request marked due` by `analytics`), for that repo only if it was read before; a console with GitHub App tokens also reads each repo not yet read ten seconds after it starts, so a first view after that read finished does not wait for GitHub, and one that fails keeps the last read, says so on the page and is
not tried on its own again for a minute (nor is a first read that failed) (`analytics: refresh failed, keeping the last read`; `analytics: refresh asked` says who
pressed the button). Only the first read, with none saved, makes the viewer wait. `analytics: pull requests not read` with the project and GitHub's error when a read fails, and the
page names the repo it left out.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `WOODSHED_HOST`, `WOODSHED_PORT` | `127.0.0.1`, `7690` | |
| `WOODSHED_CONSOLE_NAME` | `Woodshed` | What the console calls itself: the pages' title, the sign-in page's heading, the installed app's name (the manifest and the Apple title) and the console's GitHub comments. 1 to 40 printable characters, trimmed, without `< > " '` or a backtick; any other value gives the default, with a warning once. Set on the base box from Terraform's `console_name`. An installed app keeps the name it was installed with until it is installed again |
| `WOODSHED_RUNS_ON_NAME` | none | Which of the consoles that act as one GitHub App this is, for a project file's `pullRequests.runsOn: <app login>/<name>` ("Which console does the automatic work"). Lowercase letters, digits and dashes, at most 63; anything else stops the console at start |
| `WOODSHED_PUBLIC_URL` | `http://localhost:<port>` | The base of the link posted on GitHub; its host is accepted |
| `WOODSHED_HOSTS` | none | More names to accept, comma-separated |
| `WOODSHED_APP_DOMAIN` | none | Session apps answer at `<id>.<this>` ("Session apps"); none turns them off, unless `WOODSHED_APP_PORTS` is set |
| `WOODSHED_APP_PORTS` | none | On one person's console only (loopback, no sign-in): ports such as `7701-7710` the console also listens on, each lent to one session's app, which answers at `<public URL's name>:<port>` (`appPorts.mjs`, "Session apps on ports"). Not beside `WOODSHED_APP_DOMAIN`. The installer sets it with `WOODSHED_TAILSCALE=1` |
| `WOODSHED_TLS_ASK_PORT` | none | A port on `127.0.0.1` where a reverse proxy asks before getting a certificate on demand: `GET /tls-ask?domain=<name>` answers 200 for the public URL's host, `WOODSHED_HOSTS` and a session's app name, 403 otherwise (`tlsAsk.mjs`). For a console with no wildcard certificate; `providers/local/README.md` has the Caddyfile |
| `WOODSHED_ONE_PERSON` | tells by itself | `1`: one person uses this console, so the rail shows one list of every session with no Mine \| Everyone switch; `0`: always the two views. Unset, a console nobody signs in to or with one member on People is one person's. Hosted mode has no People list, so its host sets it. See "Hosted mode" |
| `WOODSHED_LOCAL_LOGIN` | `local` | The handle a local console with no sign-in gives the person using it, so My settings (their Claude token, private sessions) works there. Ignored with a GitHub App or on AWS |
| `WOODSHED_FULL_OWNER_TOKEN` | off | `1` hands a private session whose project file says `githubAccess: full` its owner's GitHub token as GitHub issued it: every repo the owner and the App reach, with every permission the App was granted, Workflows and Organization projects included, whatever the project's `githubWorkflows` and `githubProjects` say. Off, the console has GitHub scope it to its own repos of the session repo's owner and the session permissions (`sessionApi: github access for a private session` logs `repos`), as behind a host. A console with no App client secret makes no scoped token, so off, its private sessions push as the App. `0` is off |
| `WOODSHED_REQUIRE_SIGN_IN` | off | `1` requires GitHub sign-in on every route from the start, with or without a client secret. Set on the base box |
| `WOODSHED_TRUSTED_PROXIES` | loopback (`127.0.0.0/8, ::1`) | The proxies whose `X-Forwarded-For` names a request's client, for limits kept per client (the command line's waiting sign-ins, "Sign-in"): addresses or CIDR ranges, comma-separated, replacing loopback, which must then be listed itself if it is still wanted; `none` trusts no proxy. A value that is not one stops the console at start (`clientAddress.mjs`). List only what reaches the console in front of everyone else: a proxy listed here can name any client |
| `WOODSHED_TRUSTED_IDENTITY_SECRET` | none | Hosted mode: the secret a trusted proxy in front of the console signs each request's `X-Woodshed-Identity` header with, at least 32 characters. Set, that header is the only sign-in, and it is required; `role: owner` is an admin. See "Hosted mode" |
| `WOODSHED_GITHUB_BROKER_URL`, `_GITHUB_BROKER_TOKEN_FILE` | none | Hosted mode: where the console asks its host for every installation token, and a file holding the bearer it asks with. Both or neither, and never with `WOODSHED_GITHUB_APP_ID`. See "Hosted mode" |
| `WOODSHED_SUPERVISED` | on under systemd, else off | `1` says something starts the console again when it exits (a container with a restart policy), so the GitHub App setup page offers Restart; `0` says nothing does, even under systemd. See "Setting up the GitHub App from the console" |
| `WOODSHED_STATE_DIR` | `/var/lib/woodshed-cloud` (where it has always been, so an upgrade keeps finding it) | Holds `state.json` (sessions, their tokens, the polling cursors) and `webhookEvents.jsonl` (the Webhook events tab) |
| `WOODSHED_REPO`, `WOODSHED_LABEL` | none (`owner/name`), `woodshed` | The one repo this installation works on, and the label of every repo that does not name its own on its settings page ("How sessions start"). Unset, with no `WOODSHED_PROJECTS`, the console starts with no repo, and the first one an admin adds on the Repos card is the default ("Sign-in" says who may sign in until then). The local provider's installer sets it only when given `WOODSHED_REPO`, and then builds the session image from it; without, the console starts with no repo, on `woodshed-session:generic`, an image with no checkout, and every session clones its repo at start |
| `WOODSHED_PROJECTS` | one project, `WOODSHED_REPO` | The repos this installation works on, as JSON: `[{"name": "app", "repo": "owner/app", "default": true}, …]`. A name is lowercase words of letters and digits joined by single dashes, at most 32 long; a project may give `installationId`, the GitHub App installation on its repo's account, when that is not `WOODSHED_GITHUB_APP_INSTALLATION_ID`'s; names and repos are each used once; with more than one project, exactly one is `default`. Unset, the one project is `WOODSHED_REPO`, named after its repo; set beside it, `WOODSHED_REPO` must be the default's repo. A session records its project's name beside its `repo`, and its GitHub token (`/github-token`) reaches that project's repo alone (`projectTokens.mjs`). A My Woodshed session can start on any project you can write to (New session's **Project**); every project runs in the default project's session image for now, and a session on another one gets `PROJECT_REPO` and clones that repo at start (`session/entrypoint.sh`, `useProjectRepo`). A label or `/woodshed` comment on another project's issue starts or reaches a shared session on that project, with its write access, reactions, comments, the issue's assignee and board, and its pull request's chip, Slack post and gates (that repo's own project file) read on its repo; a webhook about a repo that is no project's is dropped (`webhooks: message from a repo that is not a project, dropped`). New session's `/` list and the Review tab follow the session's project too. The poll (the fallback for a lost webhook) reads every project's repo too. Questions from Slack still run on the default project; each project's own file is checked for its databases. A list that is wrong stops the console with what is wrong. Repos an admin adds on the Console settings page's Repos card are appended to this list while the console runs |
| `WOODSHED_DB_ENV_SECRETS` | none | On the local provider: the keys of the env files the databases' commands read (every `envFiles` of the project file's `databases`), comma-separated; a db-admin run is given the default project's repo settings for them. `install.sh` sets it from the project file. `WOODSHED_ENV_FILES`, from before Repo settings, is read no more |
| `WOODSHED_INSTALL_SECRET_PAIRS` | none | The secrets the repo's dependency installs read, as `secret=VARIABLE` pairs (`registry-token=REGISTRY_TOKEN`): each is a secret on the Secrets page, and reaches a session in its variable as it is, with `WOODSHED_INSTALL_SECRETS` listing the variables. A variable that is one of Woodshed's own (`SESSION_VARIABLES` in `shared/reservedNames.mjs`, or `WOODSHED_*`) stops the start. Terraform sets it from `install_secrets` |
| `WOODSHED_POLL_GITHUB` | on | `0` turns polling off; sessions then start only from `start-session.mjs` |
| `WOODSHED_WEBHOOK_QUEUE` | `woodshed-webhooks` with the `ecs` launcher, else none | The webhooks queue's name or URL; `0` turns webhooks off. Set on the base box from Terraform's queue, `<name_prefix>-webhooks`; the default is the default prefix's |
| `WOODSHED_FALLBACK_POLL_SECONDS` | `300` | How often the poll runs while webhooks arrive, and how often a pull request is read on its own while pull request webhooks arrive |
| `WOODSHED_CHECKOUT` | the console's own folder | The Woodshed git clone the Console settings page's Woodshed card follows and Update pulls. The dev console points it at a made-up one |
| `WOODSHED_ACTIONS_WORKFLOWS` | none | The avatar menu's GitHub Actions links, as `label=file.yml` pairs, comma-separated: the repo's workflows that build the images and apply the infrastructure. None leaves the group out. Set on the base box from Terraform's `console_workflow_links`. The default project's file's `workflowLinks` (docs/reference.md, "The project file") wins over it: this is read only where the file leaves that out or cannot be read, so move the links there and drop this |
| `WOODSHED_MAX_SESSIONS` | `5` | Shared sessions at once, until the Console settings page says otherwise. Set on the base box from Terraform's `max_sessions` |
| `WOODSHED_IDLE_HOURS`, `WOODSHED_LIFETIME_HOURS` | `1`, `8` | The same, for the pause and stop times |
| `WOODSHED_LAUNCHER` | `docker` | `docker` on a dev box, `ecs` in AWS |
| `WOODSHED_DATABASES`, `WOODSHED_ECS_DB_ADMIN_TASK_DEFINITION` | none | For `ecs`, both from Terraform's `databases`: the ones the installation runs, comma-separated (`postgres,mongo`, `postgres`, or empty for none), and the db-admin task's family, set only when there is one. The aws provider refuses to start without the first, or when the two disagree |
| `WOODSHED_ECS_CLUSTER`, `_ECS_TASK_DEFINITION`, `_ECS_SUBNETS`, `_ECS_SECURITY_GROUP`, `_ECS_LOG_GROUP` | none | For `ecs`; the base box bootstrap sets them from Terraform. Region from `AWS_REGION` |
| `WOODSHED_IMAGE` | `woodshed-session` | |
| `WOODSHED_SESSION_MEMORY`, `WOODSHED_SESSION_CPUS` | `6g`, `2` | Docker limits per session |
| `WOODSHED_SESSION_DOCKER` | with the `docker` launcher, every session's own Docker where the machine has Sysbox; else the machine's on one person's console (loopback, no sign-in, no hosting proxy) and none on a console others sign in to; none with `ecs` | Which Docker sessions get, so Claude can run a repo's compose services, Supabase local, Testcontainers or an image build (`../providers/local/README.md`, "Docker in a session"). Their own is a daemon inside the session's container under Sysbox's `sysbox-runc`, which reaches nothing of the machine's and goes with the session; whoever can start a session on a server is trusted with the other sessions there (`../CLAUDE.md`, Rules). The machine's is its socket, root on the machine for whoever can start a session: on a console others use, a GitHub label or comment is enough, and it reaches the secrets key and every other session, so there it takes `1`. `0` turns both off. A question from Slack never gets either, nor does a project file decide it. With `ecs`, a value only logs that a Fargate task can have neither |
| `WOODSHED_SESSION_ENV_FILE` | none | A JSON object of strings passed to every session: the shared services and secrets from the table above |
| `WOODSHED_GITHUB_APP_ID`, `_GITHUB_APP_INSTALLATION_ID`, `_GITHUB_APP_KEY_FILE` | none | The GitHub App. When set, the console mints installation tokens with the key (`githubApp.mjs`) for its own GitHub calls and for sessions, and `GH_TOKEN` is not used. With the `ecs` launcher and no key file, the key is read from `<prefix>/github-app-key`; until it has a value the console runs without GitHub |
| `WOODSHED_SECRET_PREFIX`, `WOODSHED_WEBHOOK_FUNCTION` | `woodshed/`, `woodshed-webhooks` | With the `ecs` launcher: where the Secrets page finds its secrets (and the `project` tag of those it makes), and the Lambda whose URL it sets on the GitHub App. Set on the base box from Terraform's `name_prefix`; the defaults are the default prefix's |
| `WOODSHED_LOCAL_SECRETS_DIR`, `WOODSHED_LOCAL_SECRETS_KEY_FILE` | none | On the local provider: the folder the Secrets page keeps its secrets in, one `<name>.json` each, readable by the console's user only (`providers/local/secretStore.mjs`), and the key each file is sealed with, AES-256-GCM, from a file of its own outside the folder, mode 600 (`secretKey.mjs`; `bin/secret.mjs new-key` makes one). The folder needs the key; a plain file in it is sealed at start. Each session also gets each install secret from it as it starts, unless `WOODSHED_SESSION_ENV_FILE` sets them. With the GitHub App and no key file, the App's key is read from it too. Without it, the local provider has no Secrets page |
| `WOODSHED_LOCAL_HOMES_DIR` | none | On the local provider: the folder saved Claude homes are kept in, at the same names as the S3 bucket's keys (`providers/local/homeStore.mjs`), readable by the console's user only. Without it, the local provider keeps no Claude home between sessions |
| `WOODSHED_LOCAL_DB_POSTGRES_HOST`, `_DB_POSTGRES_ROOT_USER`, `_DB_MONGO_HOST` | none | On the local provider: where each session's own databases are made, Postgres on 5432 by the first two (both or neither) and Mongo as `host:port`, each only for an engine the installation hosts, each on its own (`providers/local/postgres.yml` and `mongo.yml` run them). A db-admin run is a container of the session image (`providers/local/dbAdminRunner.mjs`); it reads the root passwords from `db-root/postgres` and `db-root/mongo` in `WOODSHED_LOCAL_SECRETS_DIR`, each for a database it runs, and sees only the database password its command makes and the env files the databases' commands read (their `envFiles`): the default project's repo settings for them, as the AWS task role does. Its flags name the default project (`--project`). A failed run's container is kept for `docker logs`, root passwords in its environment, until the next run of the same action and owner removes it. Each run's secrets are copied under `db-admin-runs/` in `WOODSHED_STATE_DIR`, which must be the same path for the docker daemon, as it is when the console runs on that machine |
| `WOODSHED_LOCAL_DOCKER_NETWORK` | none | The docker network sessions and db-admin runs join, to reach the shared services by name (`providers/local/compose.yml`'s `woodshed`) |
| `WOODSHED_LOCAL_WEBHOOK_PORT`, `_WEBHOOK_HOST`, `_WEBHOOK_URL` | none, `127.0.0.1`, none | On the local provider: where its webhook receiver listens (`providers/local/webhookReceiver.mjs`), at the Lambda's paths, `POST /github` and `POST /slack`, checked against `github-webhook-secret` and `slack-signing-secret` in `WOODSHED_LOCAL_SECRETS_DIR`, which it needs. `_WEBHOOK_URL` is the public address a proxy in front of it answers at, and the Secrets & webhooks page sets `<url>/github` on the GitHub App. A message the console fails on is tried three times; one still waiting when the console restarts is lost, and the poll finds it |
| `WOODSHED_TUNNEL_POSTGRES`, `_TUNNEL_MONGO` | none | Where `woodshed-db.mjs`'s connections go, as `host:port`, each used only for a database the installation runs. Each one is a tunnel of its own, and the script listens for those alone; without either, or without own databases, My settings has no From your computer. Without the Postgres one there is no Restore a dump for Postgres either, and without the Mongo one none for Mongo. Set on the base box, for the databases it runs: RDS and the box's private address |
| `WOODSHED_SESSION_API_HOST`, `_SESSION_API_PORT` | none, `7691` | With the App: the address the session API listens on (`sessionApi.mjs`). In AWS, the base box's private IP, which only session tasks can reach |
| `WOODSHED_PROD_MCP_URL` | none | Production debugging ("Production access" above): one production MCP server from the environment, `woodshed-prod`, such as woodshed-prod-mcp, which the console's relay at `/prod-mcp` on the session API reaches, beside those Console settings adds. Set on the base box from Terraform's `prod_mcp.url` |
| `WOODSHED_PROD_MCP_PEOPLE`, `_PROD_MCP_REPOS` | none | Whose My Woodshed sessions, on which repos, may use it: GitHub logins and `owner/name`, comma-separated, or `*` for all. Empty is nobody |
| `WOODSHED_PROD_MCP_REMOVE_AFTER_HOURS` | `24` | How long a tainted session is kept, stopped, for its Resume, before it is removed with all it kept, until Console settings' Retention card says otherwise |
| `WOODSHED_OIDC_ISSUER` | `WOODSHED_PUBLIC_URL` | The issuer the relay's signed tokens name, whose `/.well-known/jwks.json` an MCP server fetches: the console's public address, unless its documents are served from another name |
| `WOODSHED_EGRESS_PORT`, `WOODSHED_EGRESS_PROXY_URL` | `7693`, the session env's `WOODSHED_CONSOLE_URL` on that port | The egress proxy a tainted session leaves through (`egressProxy.mjs`), on the session API's address, and the URL sessions reach it at (on AWS, the base box's private address, from Terraform) |
| `WOODSHED_ECS_GUARDED_SUBNETS`, `_ECS_GUARDED_SECURITY_GROUP` | none | For `ecs` with `prod_mcp`: the network a session that may use production starts on (`../providers/aws/README.md`, "Production access"). Both or neither |
| `GH_TOKEN` | `gh auth token` | Without the App: polls, comments and reacts. Sessions push with it too unless the env file sets its own `GH_TOKEN`, and the console warns at startup when it does not: your own token reaches far more than this repo, which undoes the narrow token "Why permissions are off" in `../session/README.md` relies on |

These had an older prefix until the project became Woodshed, which is no longer read: a console given one without its
current name refuses to start, naming it (`../docs/reference.md`, "Renamed variables", which also has the two named otherwise).

Tests: `node --test woodshed/console/*.test.mjs`.

## Review models

A person picks the model each reviewer runs on, on My settings' Reviews card (a Model column beside each reviewer) or with
`woodshed config set review-models claude=sonnet,codex=gpt-6.3-astra`. Picks are kept with their settings (`userSettings.mjs`,
`reviewModels`; `POST /api/my/reviews` with `{"models": {…}}`, which leaves who reviews as it is) and checked by
`shared/agents.cjs` (`reviewModelOk`: Claude Code takes opus, sonnet, haiku or fable; the others a model name; OpenCode's
is `provider/model`). When a review starts, `reviewAgents.forReview` hands the picks of the reviewers that run to the
fleet, which keeps them on the review and sets `REVIEW_MODELS` (`claude=sonnet codex=gpt-5.5`, in `PER_SESSION_ENV`).
`session/review.sh` passes each to its reviewer's `--model`. A reviewer with no pick runs on its default: Claude Code on
`opus`, as reviews always did, the others on their own agent's. An OpenCode pick from a provider other than the one
its review runs on is ignored, with a line in the pane. The project file's `pullRequests.review` does not set models.
