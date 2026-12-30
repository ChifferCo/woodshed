# shellcheck shell=bash
# Starts the relay for the session, before claude. Sourced by session/entrypoint.sh, whose log and variables it uses.
# It runs where an admin turned Live Chat on (Console settings, the /settings answer's liveChat), in a private
# coding session whose claude calls Anthropic on its owner's own token. Never where claude goes through the console (a
# shared or tainted session, WOODSHED_CLAUDE_AUTH) or where the network goes through a proxy, its egress proxy or one the
# installation's environment names, which the relay does not speak to.
#
# Sets WOODSHED_LIVE_CHAT_PORT, for address.sh, and WOODSHED_LIVE_CHAT_DIR, for statusd, only once the relay has its port:
# without them everything is as it is with the setting off.
startLiveChat() {
  [ "${OWNER_LIVE_CHAT:-}" = true ] && [ "${AGENT:-claude}" = claude ] && [ -z "${SESSION_MODE:-}" ] || return 0
  if [ "${WOODSHED_CLAUDE_AUTH:-}" != own ] || [ -n "${WOODSHED_EGRESS_PROXY:-}" ]; then
    log "Live Chat left off: this session's calls go through the console"
    return 0
  fi
  if [ -n "${HTTPS_PROXY:-}${https_proxy:-}${HTTP_PROXY:-}${http_proxy:-}" ]; then
    log "Live Chat left off: this session's calls go through a proxy"
    return 0
  fi
  local port=${LIVE_CHAT_PORT:-7689} dir=${LIVE_CHAT_DIR:-/tmp/woodshed-live-chat} pid i
  mkdir -p -m 700 "$dir"
  rm -f "$dir/ready"
  # Nothing of the session's environment: the relay needs no secret of it.
  env -i PATH="$PATH" HOME="$HOME" bash "$SESSION_DIR/liveChat/run.sh" "$port" "$dir" &
  pid=$!
  for ((i = 0; i < ${LIVE_CHAT_WAIT:-50}; i++)); do
    # The relay's own word that it has the port, not only that something answers there.
    if [ -e "$dir/ready" ]; then
      export WOODSHED_LIVE_CHAT_PORT=$port WOODSHED_LIVE_CHAT_DIR=$dir
      log "Live Chat started" "(port: $port)"
      return 0
    fi
    sleep 0.1
  done
  kill "$pid" 2>/dev/null || true
  log "WARNING: Live Chat did not start, claude calls Anthropic directly"
}
startLiveChat
