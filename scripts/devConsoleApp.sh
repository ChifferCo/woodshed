#!/usr/bin/env bash
# Woodshed's own app (.woodshed/project.yaml): the dev console with its made-up sessions, for a session working on this
# repo. `start` runs it in a session of its own and returns once it answers; `stop` stops it.
#   bash scripts/devConsoleApp.sh start|stop
# It has a local secret store (DEV_CONSOLE_REPO_SETTINGS), so My settings saves. DEV_CONSOLE_PORT moves it off 7690; the log and pid file are under ~/.cache/woodshed-dev-console/.
# DEV_CONSOLE_PORT=0 lets the system pick the port, for tests run side by side: `start` says it in its "up at" line,
# and keeps it in console.port there for `stop`.
set -euo pipefail

PORT=${DEV_CONSOLE_PORT:-7690}
DIR=$HOME/.cache/woodshed-dev-console
LOG=$DIR/console.log
PID_FILE=$DIR/console.pid
PORT_FILE=$DIR/console.port
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
WAIT_STEPS=60
# The port a console this script started on 0 got, while that console still runs: after a crash the port may be
# another program's by now, and the file is dropped.
if [[ $PORT == 0 && -s $PORT_FILE ]]; then
  if [[ -s $PID_FILE ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then PORT=$(cat "$PORT_FILE"); else rm -f "$PORT_FILE"; fi
fi

answers() {
  [[ $PORT != 0 ]] && (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null
}

start() {
  mkdir -p "$DIR"
  if answers; then
    echo "devConsoleApp: something already answers on port $PORT, left as it is"
    return 0
  fi
  echo "devConsoleApp: starting the dev console on port $PORT" | tee -a "$LOG"
  local logFrom
  logFrom=$(($(wc -c <"$LOG") + 1))
  # In a session, Open app's requests name the session's app host, which only the console in front knows.
  local sessionApp=0
  if [[ -n ${SESSION_ID:-} ]]; then sessionApp=1; fi
  # Made-up sessions only, never a real agent: this console has no sign-in, and Open app and app shares reach it. A real
  # claude or codex runs on its owner's credentials, so it is a separate console on another port Open app never
  # forwards (CLAUDE.md, "Checking a console page change in a browser").
  # Open app and app shares reach this console with no sign-in, so it never keeps a real Slack sign-in: connecting stops
  # at Slack's own page and the pasted address is refused.
  WOODSHED_SLACK_SIGN_IN_REFUSED='this app is shared with no sign-in, so it keeps no real Slack sign-in' DEV_CONSOLE_REPO_SETTINGS=1 DEV_CONSOLE_REAL_CODEX=0 DEV_CONSOLE_REAL_CLAUDE=0 DEV_CONSOLE_SESSION_APP=$sessionApp setsid node "$REPO/console/bin/devConsole.mjs" "$PORT" >>"$LOG" 2>&1 </dev/null &
  local pid=$!
  echo "$pid" >"$PID_FILE"
  for _ in $(seq "$WAIT_STEPS"); do
    # On 0, the port it got is in its listening line.
    if [[ $PORT == 0 ]]; then
      local got
      got=$(tail -c "+$logFrom" "$LOG" | sed -nE 's/^dev console: listening \{ port: ([0-9]+) \}$/\1/p' | head -n 1)
      if [[ -n $got ]]; then
        PORT=$got
        echo "$PORT" >"$PORT_FILE"
      fi
    fi
    if answers; then
      echo "devConsoleApp: up at http://localhost:$PORT/s/aaaa1111 (pid $pid); a review at /s/beadfeed?tab=review"
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.5
  done
  echo "devConsoleApp: the dev console did not answer on port $PORT; the end of its log:" >&2
  tail -n 20 "$LOG" >&2
  return 1
}

stop() {
  if [[ ! -s $PID_FILE ]]; then
    echo "devConsoleApp: no dev console started by this script"
    return 0
  fi
  local pid
  pid=$(cat "$PID_FILE")
  # setsid made it the leader of its own group, so this reaches the console it runs as well.
  kill -TERM -- "-$pid" 2>/dev/null || true
  for _ in $(seq "$WAIT_STEPS"); do
    if ! answers; then break; fi
    sleep 0.5
  done
  rm -f "$PID_FILE" "$PORT_FILE"
  if answers; then
    echo "devConsoleApp: port $PORT still answers after stopping pid $pid" >&2
    return 1
  fi
  echo "devConsoleApp: stopped (pid $pid)"
}

case ${1:-} in
  start) start ;;
  stop) stop ;;
  *)
    echo "usage: bash scripts/devConsoleApp.sh start|stop" >&2
    exit 2
    ;;
esac
