# Live Chat

Claude files a message in its transcript only once the message is over, tool calls and all. Chat reads that transcript,
so a line said before a long edit shows only when the edit is written. With Live Chat on, Chat shows it as it is written.

```
claude <────> relay.mjs <────> api.anthropic.com
  |              | a copy of the text
  |              v
  |         <dir>/<conversation>.json ──> GET /transcript ──> Chat   as it is written
  v                                          ^
transcript ──────────────────────────────────┘                       once the message is over
```

The relay passes each call on as it is and keeps the text of the message being written, and the words claude gives of its
thinking: a line it says before a tool call can come as those, with no text at all. `GET /transcript` puts it after
the transcript's entries (`unfiled: true`, no `id`) until the transcript holds a line with the same message id.

## Who gets it

Off by default. An admin turns it on for everyone: Console settings, **Live Chat**. It reaches each person's next private
Claude Code session in the `/settings` answer (`liveChat`). `start.sh` leaves it off, whatever the setting, for another agent,
for a question, QA run or review, where claude's calls go through the console (a shared or tainted session), and where
they go through a proxy, which the relay does not speak to: the console's egress proxy (`WOODSHED_EGRESS_PROXY`) or one
the installation's environment names (`HTTPS_PROXY` and the like). A session that sees production data later has its
claude reopened on the console's proxy, without the relay.

An agent Claude started beside the session's own goes through the relay too, with a file of its own.

## The files

| File | What it does |
| --- | --- |
| `start.sh` | Sourced by `session/entrypoint.sh` before claude starts: decides, starts `run.sh`, waits until the relay says it has its port, and only then sets `WOODSHED_LIVE_CHAT_PORT` and `WOODSHED_LIVE_CHAT_DIR` |
| `run.sh` | Keeps the relay running: one that ends is started again on the same port |
| `relay.mjs` | The relay, on 127.0.0.1:7689 |
| `liveText.mjs` | Reads the text from the API's stream, keeps it, and merges it with the transcript |
| `address.sh` | Sourced by `session/bin/claude`: points claude at the relay while it answers |
| `devRelay.mjs` | The same relay for the dev console's real claude (`DEV_CONSOLE_CLAUDE_RELAY=1`) |

Outside this folder: `session/bin/claude` sources `address.sh`, `session/entrypoint.sh` sources `start.sh` and reads the
setting, `session/sessionTranscript.mjs` merges the text (`live`), which `statusd.mjs` and `agents.mjs` pass it, the port
is reserved (`dockerPorts.mjs`, `shared/reservedNames.mjs`), and the page leaves an unfiled reply out of what a screen
reader hears (`console/public/chat.js`). The setting is the console's (`userSettings.mjs`, `server.mjs`, `sessionApi.mjs`,
`public/consoleSettings.js`).

## What to know

Measured on Claude Code 2.1.358:

- Behind an address that is not Anthropic's, claude has no `/remote-control` and no `/ultrareview`. `address.sh` is not
  reached by a claude on a login, so `/woodshed:remote-control`, which signs in and reopens claude, takes that session
  off the relay: Remote Control's own address is back, and Chat is late again.
- Behind such an address claude also skips its organization's server-managed settings, such as permission rules set in
  claude.ai. The switch says so.
- A subagent's calls name it in a header, a command's own calls name no session, and the title's and a web search's offer
  none of claude's own tools: none is copied. A compaction's summary is told by its tag.
- A relay killed mid-message costs a retry, which claude makes by itself.
- The credential passes through the relay, which never logs or keeps it, nor any part of a request. The text is kept in
  a folder only the session's user reads, as the transcript is.
