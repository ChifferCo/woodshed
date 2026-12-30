# Working on Woodshed

- Woodshed is dependency-free Node ESM with no build step. Read `CLAUDE.md` before changing anything, and the
  README of the folder you change.
- Its checks are `node --test $(git ls-files '*.test.mjs' '**/*.test.mjs')`, which CI runs, and for a change to
  the console's pages, the page itself.
- This repo's app is the dev console, which serves made-up sessions with no AWS, GitHub or Docker. Start it with
  **Start app**, or yourself with `bash scripts/devConsoleApp.sh start` (`stop` stops it), not with a bare
  `node console/bin/devConsole.mjs`: the script's console also answers behind **Open app** and writes the log that
  tells a pull request the app was started. Check each page you change at `http://localhost:7690/s/aaaa1111` in the
  Playwright browser; people check it through **Open app**. A change to `console/public/` cannot open a pull request
  until the app has been started in the session. Files in `console/public/` are read on each request; after changing
  the console's server code (`console/*.mjs`), stop and start the app again.
- Under `## Proof` in the pull request: the tests that ran, and for a page, what the page showed.
- **Review your change before you open its pull request**, so that the review on the pull request finds little. Once the
  work is done, tested and committed:
  1. Run `/code-review medium` on the branch (an agent without that command reviews `git diff origin/main...HEAD`
     itself, from the start, as if someone else wrote it). Hold the diff against `CLAUDE.md`, `.woodshed/review.md`
     and `.woodshed/riskAreas.md` too, as they are on `origin/main`, which is what the pull request's review reads.
  2. When the change touches anything `.woodshed/riskAreas.md` lists, also have a second agent review it, of another
     kind than you: from Claude Code, `woodshed-session agent new --agent codex --wait "<prompt>"`. Name the commits
     and those three files in its prompt, tell it to change nothing, and stop it once it answered (`woodshed-session
     agent stop <agent-N>`). If it cannot run here, go on without it and say so under `## Proof`.
  3. Fix what is real, and run again the tests and the proof your fixes touch. Then review the fixes alone, from the
     last commit reviewed (`git diff <that commit>..HEAD`). What you leave as it is needs a reason, not a fix.
  4. Then open the pull request. Say under `## Proof`, in one line, what reviewed it and what that changed.

  A change to words alone, such as docs or a comment, needs only your own read of the diff.
- **Answer a review with one push.** Wait until the review of the pull request has finished, read every finding, fix all
  that are real together, review those fixes as in step 3, and push once: on a pull request that is ready, each push
  starts another review. A draft gets none, so do not wait for one there.
- This repo is public: every branch, commit, pull request and comment is too, from the first push. Keep out of them
  anything about the installation you run in: links to its console, Slack, Notion or other private repos, its log
  lines, account ids, domains and people's emails, and screenshots that show its data. Prove a change with the dev
  console's made-up sessions and with tests; where the proof needs the installation, say what you checked in words.
- Commit messages and pull request titles are one line in Conventional Commits form, `type(scope): summary` (`feat`,
  `fix`, `docs`, `refactor`, `test`, `chore`, `ci` or `perf`), lowercase and imperative. No body unless a reader
  needs the why, and no trailers: no `Co-Authored-By`, no session links, no generated-by footers. Pull requests are
  squash-merged with their title as the commit message, so the title is what the history keeps: the branch's own
  commits (Woodshed's `WIP:` checkpoints, merges of main, a body or a trailer) never reach main, and a review does not
  hold them against a pull request.
- For a change people can see, such as a console page, show it under `## Proof` with screenshots: take them from the
  dev console's made-up sessions, never from a real installation, push them with
  `scripts/prAssets.sh <pr>-<slug> name.png=path …`, and embed the URLs it prints (`![name](url)`). Show before and
  after when the change alters something that exists. It keeps them on `refs/pr-assets/<pr>-<slug>`, not a branch.
  A re-run, to add or replace an image, gives new URLs for every image on the ref, so put the latest ones in the body.
