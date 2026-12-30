#!/bin/bash
# Keeps the relay running: one that ends is started again on the same port, since a claude already pointed at it has no
# other way to Anthropic, and tries a refused call again by itself. One that keeps ending at once is tried less often.
#
#   run.sh <port> <dir>
here=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")
child=
trap 'kill "$child" 2>/dev/null; exit 0' TERM INT
pause=0.3
while :; do
  began=$SECONDS
  node "$here/relay.mjs" "$1" "$2" &
  child=$!
  wait "$child"
  echo "liveChat: relay ended, starting it again (exit: $?)"
  if [ $((SECONDS - began)) -ge 10 ]; then pause=0.3; elif [ "$pause" = 0.3 ]; then pause=1; else pause=5; fi
  sleep "$pause" &
  child=$!
  wait "$child"
done
