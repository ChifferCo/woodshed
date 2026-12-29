# The desktop app

Woodshed's console in a window of its own, for macOS, Windows and Linux, built on Electron. It is the console's page as
a browser shows it, with three things a browser tab does not give:

- **A notification when one of your sessions needs you**, or finished its turn. Clicking it opens that session, and
  the bell in the rail's foot, beside your avatar, lists the latest ones.
- **A badge** counting your sessions that are asking for you: the Dock's (macOS) or the launcher's (Linux) own count, and
  on Windows, which has none, the count drawn over the taskbar button (`overlay.mjs`, from the images in `badges/`,
  which `renderBadges.mjs` draws in the design system's `wait` yellow), with the same in words for screen readers.
- **A window in cmd+tab / alt+tab** with Woodshed's mark, which keeps its size and place between starts.

It holds no token and talks to nothing but the console you typed (and, in a released macOS app, this project's GitHub
releases, for its updates): you sign in on the console's own page, as in a browser, and the cookie stays in the app's
profile.

This folder is the only part of Woodshed with dependencies (Electron and electron-builder, as dev dependencies). The
console, the sessions and the providers stay plain Node with none, and nothing outside this folder imports from it.

## Running it

From this folder, with Node 22 or later:

```bash
npm install
npm start
```

It opens the hosted console, `https://console.woodshed.run`, until you pick another. For a self-hosted installation,
**File → Change console…** asks for the console's address: the one you open in your browser (`https://woodshed.example.com`,
or `localhost:7690` for a console on this computer). Plain `http://` is accepted only for a console on this computer,
since sign-in cookies need https anywhere else. The app checks that the address answers like a console (its
`/api/me`, which a console gives signed out too), keeps it, and opens it on every start after.

`npm start -- --console=localhost:7690` opens a console for that run without saving it, for trying a dev console
(`node console/bin/devConsole.mjs`). It is a flag, not an environment variable, on purpose: `WOODSHED_CONSOLE_URL` is
already set inside every session.

## Building installers

```bash
npm run dist                  # this machine's platform
npm run dist -- --mac         # .dmg and .zip
npm run dist -- --win         # NSIS installer
npm run dist -- --linux       # AppImage and .deb
```

They land in `dist/`; the macOS ones run on Apple silicon and Intel alike. The builds are unsigned: macOS Gatekeeper and
Windows SmartScreen warn on first open unless you sign them yourself (electron-builder's `CSC_LINK` and
`CSC_KEY_PASSWORD`, and Apple's notarization). An app built this way never looks for updates.

The icon, `icon.png`, is the console's mark (`shared/pwa.mjs`) on Apple's icon grid: a rounded tile with a margin and
a shadow, since the Dock shows a PNG as it is and the web app's full-bleed square sits there as a box.
`renderIcon.mjs` draws it; run `npx electron renderIcon.mjs` here after the mark changes, and commit the file.

Run from a checkout (`npm start`), macOS names the app Electron in the Dock's tooltip and the app menu: that name comes
from Electron's own bundle, and only a built app (`npm run dist`) is called Woodshed there.

## Releasing the macOS app

`.github/workflows/desktop.yml` builds, signs, notarizes and releases it. For a new version:

1. Change `version` in `package.json` (`npm version --no-git-tag-version 0.2.0`, which changes the lockfile too) in a
   pull request, and merge it.
2. Tag that commit of main `desktop-v0.2.0` and push the tag.
3. Approve the `release` job, which waits for a reviewer of the `desktop-release` environment.

It makes a GitHub release with `Woodshed-mac.dmg`, the download (`releases/latest/download/Woodshed-mac.dmg` on this
repository is always the newest), and `Woodshed-mac.zip` and `mac-update.json`, which installed apps update from. They read the **latest** release's, so a release of anything else
in this repository must not be marked latest.

Before the first one, once:

- **A Developer ID Application certificate**, from the Apple developer account. Only its Account Holder can make one.
  Export it with its private key from Keychain Access as a `.p12`, with a password. Keep to the same account from then
  on: an installed app takes no update signed by another.
- **An App Store Connect API key** for the notary service: a team key (Users and Access, Integrations) with the
  Developer role, whose `.p8` downloads once.
- **The `desktop-release` environment**, in the repository's settings, with **required reviewers** and, under deployment
  branches and tags, the tag pattern `desktop-v*` alone. Set those before its secrets:

  | Secret | Value |
  | --- | --- |
  | `MAC_CERTIFICATE_P12` | the `.p12`, as `base64 -i certificate.p12` prints it |
  | `MAC_CERTIFICATE_PASSWORD` | its password |
  | `NOTARY_KEY` | the `.p8`'s text |
  | `NOTARY_KEY_ID`, `NOTARY_ISSUER` | the key's ID, and the issuer ID above the list of keys |

  They belong in the environment, never in the repository's own secrets, which any workflow on a branch can read.

The job that holds the certificate runs no npm package: the app comes to it already built, and `releaseMac.sh` signs it
with Apple's tools alone. A pull request that touches this folder runs the same script on a Mac with a certificate made
on the spot, then `checkMac.sh` installs the app from its disk image, opens it on a dev console and has it update itself.

**Updates.** A released macOS app looks for a newer version as it starts and every 6 hours, downloads it and says so. A
click on that notification, or **Woodshed → Restart to Update**, installs it at once; otherwise the next start does.
**Woodshed → Check for Updates…** looks now. It is Electron's own updater (`updates.mjs`), which installs only an app
signed by the same developer. Opened from anywhere but an Applications folder, such as the disk image itself, it may
not be able to replace itself, and says to move it there. The Windows and Linux builds do not update themselves.

## Where links go

`links.mjs` decides, for every navigation and every window the page opens:

| Address | Where |
| --- | --- |
| The console itself | The app: the main window, or a window of its own for what the page opens in a new tab (a terminal, a database viewer) |
| A session's app, editor or viewer on the console's app domain, or another port of a local console's host | The default browser, which signs in to it there: a hosted console's proxy signs the browser in on the apps' names, and a window of the app's had no such sign-in ("This app's name did not say who you are") |
| The console's **Sign in with GitHub** (`/auth/start`) | The default browser, which hands the sign-in back (below); on a console that cannot, the window, as GitHub's sign-in pages (`/login…`, `/session`, `/sessions/…`) are |
| Everything else: pull requests, issues, docs | The default browser |

## Signing in

As native apps do, the app signs in through your default browser, where you are usually signed in to GitHub already
(`signIn.mjs`; the console's side is `console/desktopSignIn.mjs`, and console/README.md's "Sign-in" has the routes):

1. **Sign in with GitHub** on the console's page opens the browser at the console's `/auth/desktop`, with the SHA-256
   of a verifier only the app holds. The window says to finish there.
2. The browser signs in to the console as it always does (a click, when GitHub knows you), then asks **Sign in to the
   Woodshed app?** as whom. Its button, and only that, makes the code: another program could open the browser at the
   same page, but not press it. The next page opens `woodshed://signed-in?code=…&challenge=…`, and the browser asks whether to open
   Woodshed: say yes.
3. The app claims the code with its verifier, gets a session of its own, and opens where you were going. A code
   another program catches is no use without the verifier, works once, and lasts two minutes; a link the app started
   no sign-in for, or whose challenge is not the waiting sign-in's (an older tab, another console), is ignored and
   leaves that sign-in waiting. The claim follows no redirect, a claim that finishes after you moved on (Change
   console…) signs the app in but leaves the window where you are, and the page to open after it is always a path on
   that console.

`/auth/desktop/ready` also names the paths the console's pages sign in at (`signInPaths`): `/auth/start` on a console
of its own, the host's on one behind a program that signs people in itself (the hosted console's `/account/sign-in`,
which its `/login` redirects to). The app sends a click or a redirect to any of them to the browser. A console that
cannot hand the sign-in back (one from before this, or behind a proxy that answers none of these routes) is signed in
to inside the window, as in a browser. The waiting
page's **Sign in in this window instead** does the same anywhere.

`woodshed://` is the app's: a built app registers it (electron-builder's `protocols`); `npm start` registers Electron,
with this folder as its argument.

## Notifications and the badge

The main process reads `/api/sessions` every 20 seconds with the window's cookie, as the rail does, and `attention.mjs`
picks out your sessions, as the rail's Mine does (your private sessions, and the shared ones you started or have; every
session on a console one person uses). The badge counts your running sessions whose claude asks for you (`needs-you`). A
notification is a change between two reads, in the console's words, and clicking it opens that session:

| Kind | Says | On at first |
| --- | --- | --- |
| A session needs you | `Needs you: claude is asking a question.` | Yes |
| A session is done with its turn | `Done: claude finished its turn.` (only once it waits on nothing: not while it is in review, or a background job it waits on, such as a CI poll or another session, still runs; a session that asked the session that started it a question rings as needing you) | Yes |
| A session failed | `Failed: <its error's first line>.`, or `Failed: it did not start in time.` | Yes |
| A session ran out of memory or stopped answering | `Out of memory: a process in this session was killed for using more memory than the session has (its limit is 8 GB).`, `Out of memory: the session's container was killed …` or `Not answering: …` (console/memoryNotice.mjs), once for each kill or quiet spell; the session's page says what to do | Yes |
| A session is assigned to you | `Assigned to you by <name>.`, when someone else hands you a shared session | Yes |
| A pull request is opened | `Pull request opened: PR 12, <title>.` (not the one a session was started on) | Yes |
| A pull request is merged or closed | `Merged: PR 12, <title>.` or `Closed without merging: …` | Yes |
| A review of your pull request finished | `Review finished: approved.`, `changes requested`, `commented`, `approved, held until QA reports`, or `Review finished without a verdict.` | No: every pull request gets one, again on each push, and its verdict reaches the session that opened the pull request |
| A QA run on your pull request finished | `QA passed: <its check's title>.`, `QA failed: …` or `QA finished: …` | No: as reviews |
| A pull request's checks fail or pass | `Checks failing: 1 of 5 on PR 12, <title>.` or `Checks passing: all 5 on …` | No: each push runs them again, and claude usually watches them itself |
| A session is paused at its idle or lifetime limit | `Paused: idle 2 h. Resume it from the console.` | No: an idle pause follows a needs-you or done already heard |

**Where it shows.** With the app's window in front, a notification is not the OS's: the console's page shows it as a
card at the window's bottom right, beside the bell (below), which opens its session and goes after 10 seconds (held
while the pointer is on it). Behind other windows, minimised or closed, it is the OS's. Every page of the console shows
the cards (the bell is the rail's, ⌘J's dialog any page's); a console from before them gets the OS's in front too.

**Opening a session clears its notifications**: under the bell, the OS's (taken back from its notification centre),
and its cards, however it was opened (the rail, a link, a notification), and on coming back to the window while it
shows that session.

Clicking a notification opens its session. The app holds each one it showed (the 50 latest, closing an older one) until it is clicked: one
nothing refers to is garbage collected, and its click then fires nothing, so the OS only brings the window forward on
whatever session it showed.

**The bell.** In the app the console's rail has a bell in its foot, beside the user menu (`console/public/notificationBell.js`), listing the
notifications the app showed, one row per session: its name, what it said last and when, and how many times it
notified, each opening its session. Sessions with something new come first, under New, then the rest, dimmed, under
Earlier. Its count is the sessions with something new: a notification is read once its session is opened (from the list, a card, the OS's,
the rail or a link), or with the list's Mark all read. Opening the list marks nothing. **⌘J** (Ctrl+J off a Mac) opens
the same list in the middle of the screen, on any page of the console: ↑↓ pick one, ⏎ opens its session, esc closes it;
the command palette lists it as Notifications. A notification about the session you are looking at is
listed as seen and not shown. The list is kept by the main process (`notificationLog.mjs`), in memory, for this console
and this sign-in: Change console…, signing in and signing out empty it, and so does quitting the app. The page reads it
through the preload's `window.woodshedNotifications` (below).

**In a browser** the console has the same bell, ⌘J and cards, with no app (`console/public/browserNotifications.js`):
the page runs this folder's `attention.mjs`, which the console serves as `/static/attention.mjs` (its image copies the
file), on the same `/api/sessions` every 20 s, with the default kinds (File → Notifications is the app's). One tab of
the browser reads, holding a Web Lock until it closes, and every tab shares the list in `localStorage`, for that person.
A notification shows as a card in the tab that has the focus, and nowhere else; with no tab in front, as the browser's
own notification once the person allowed them with the list's **Notify me outside this tab**. Opening a session in any
tab marks its notifications read and closes the browser's; Sign out takes the list. Unlike the app, nothing reads
once every tab is closed. The
app's page has its own list, and the browser's stays off there.

**File → Notifications** switches each kind on or off, kept in the app's `settings.json` under `notifications`; the
badge counts whatever they say. A switched-off kind is still followed, so switching it on replays nothing. A session
with several changes in one read rings once, for the most pressing. The first read after a start notifies about nothing,
so opening the app does not replay every waiting session, nor does a session you are looking at. A pull request's review
decision is left out: Woodshed's own review rings from its review session, and a person's review reaches the session
that opened the pull request, whose next needs-you or done rings. Questions from Slack never count, and a review or QA
run only for its verdict, when that is switched on: never for failing, pausing or being handed over. Signed out, the badge is cleared and what was seen forgotten, so signing in again starts
from a first read. A read that answers after Change console… (or a sign-in) is dropped: it can neither change the new
console's badge nor notify about the old one's sessions.

## What a page may do

Windows run with context isolation, the sandbox and no Node. The preload exposes the app's own setup and sign-in pages'
calls to them alone, and to any other page in the main window the notifications list (`list`, `markRead`, `onChange`, `onArrived`),
which main.mjs answers only to the console's own page there. The console's page may use the microphone (dictation), notifications and the clipboard;
anything else is refused. No page may add a `<webview>`.

## Checks

`node --test desktop/*.test.mjs` (part of Woodshed's `node --test` run; a bare `desktop/` would run `main.mjs` too, which needs Electron) checks `links.mjs`, `attention.mjs`, `notificationLog.mjs`, `updates.mjs`
and the others that need no Electron. To see the app itself, start a dev console (`bash scripts/devConsoleApp.sh start` from the repo's root) and
`npm start -- --console=localhost:7690`.
