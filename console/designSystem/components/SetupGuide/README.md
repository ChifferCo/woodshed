The setup guide walks a person who has never opened a terminal through setting an agent up on their own computer, by
hand. My settings' sign-in rows use it for Claude, Codex, Grok Build, OpenCode and Antigravity CLI (`guide` in
`public/mySettings.js`, `.setup-guide` in `public/style.css`). The words and commands come from `shared/agents.cjs`
(`setupGuide`, `pasteCheck`), so every agent says the same thing the same way.

- **Your computer** first: a Segmented of **Mac**, **Windows** and **Linux**. It opens on the computer the browser runs on
  (`setupOsOf`), and a pick is kept in this browser (`woodshed-setup-os`) for every row, since a person sets up their
  agents on one computer. It only changes what the steps show: nothing is saved on the console.
- Then one `form-note` line saying once how to run a command (**For each command: press Copy, paste it into Terminal with
  ⌘ V, and press Return**, in the computer's own words), so no step repeats it.
- Then five numbered steps (`.cmd-steps`), each number in a round badge (24px, `slate` on `slate-tint`, 700) so each step
  stands apart at a glance, each with a bold title (`cmd-step-title`, `ink` 600), one short line saying what to
  do, the command in its own box with **Copy** where there is one (Commands to copy), and a `form-note` saying what they
  should see when it worked, or what to do when it did not. A `line-soft` rule parts the steps.
  1. **Open Terminal** (PowerShell on Windows): the keys that open it.
  2. **Install <product>**: the tool's own one-line installer from its docs, which needs nothing installed first. Where a
     tool has none (OpenCode on Windows), the step says where to download it, with no box.
  3. **Sign in**: the command that opens the browser, and which account to sign in with. It says no desktop app is needed.
  4. **Copy your sign-in**: a line that puts the saved file on the clipboard without printing it (`pbcopy`, `xclip`,
     `Set-Clipboard`), with "Nothing appears. That is right." Claude Code prints its token instead: the step says how to
     select and copy it, including when it wraps onto a second line.
  5. **Paste it below and press Save**, with the browser's paste keys (never the terminal's).
- A `form-note` after the steps holds a second way in, when there is one (an API key, which needs no terminal), and the
  one consequence of saving.
- **The paste check** (`.paste-check`) sits under the paste box once something is in it, a `role="status"` line: a
  `✓ Looks right` pill (`is-ok`) or a `Check this` pill (`is-warn`, never `bad`: nothing failed yet), then one sentence.
  It names the usual mistakes in words: a command pasted in place of what it printed, half a token that wrapped, an API
  key where a plan's token goes, a file cut short. It never disables Save: the console's own check decides, and says
  why when it refuses.
- On Claude Code's and Antigravity CLI's cards, the guide shows in full until a sign-in is saved, then folds under **How
  to get a sign-in** (or **How to make a token**). The Codex, Grok Build and OpenCode cards put it on **By hand**, below.
- **The command line's way first.** For an agent `woodshed sign-in` signs in (Codex, Grok Build, OpenCode), the card
  opens on a Segmented of **Woodshed CLI** and **By hand** (Windows opens on By hand: the command line's installer runs on
  a Mac or Linux). Woodshed CLI is one `form-note` sentence and the command with **Copy**. Setting the command line up
  (Open Terminal, its install line, `woodshed login`) is optional, once on each computer: an outline button
  (`btn btn-plain`) under the command, **First time? Set up the woodshed command line ▾** (or **Set it up on another
  computer ▾** once a command line is signed in), shows its steps and becomes **Hide the setup ▴**. By hand is this guide
  and the paste box, shown in full: OpenCode's says nothing of an API key, which its Save refuses (it takes OpenCode's own
  `auth.json`). Remove sits beside Save and Show on every card.
- The way to sign in has its own heading (`sub-head`): **Sign in**, or **Sign in again** once one is saved. Above it,
  what is saved is a few rows (`set-rows`, as the Command line card's), never sentences: Codex's **Saved** (a ChatGPT
  login or an API key; the date is on the pill) and **Reviews can use it until** (or **Reviews** with an `is-warn`
  **Expired** pill and one line on what runs meanwhile). The card's general line ("Codex in New session…") shows only
  while nothing is saved.
