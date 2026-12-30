# shellcheck shell=bash
# Points claude at the relay, only while it answers. Sourced by session/bin/claude for a claude on its owner's token,
# after it dealt with one on a login: Remote Control needs Anthropic's own address.
if [ -n "${WOODSHED_LIVE_CHAT_PORT:-}" ] && (exec 3<>"/dev/tcp/127.0.0.1/$WOODSHED_LIVE_CHAT_PORT") 2>/dev/null; then
  export ANTHROPIC_BASE_URL=http://127.0.0.1:$WOODSHED_LIVE_CHAT_PORT
fi
