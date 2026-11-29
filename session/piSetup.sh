# shellcheck shell=bash
# Pi (https://pi.dev, shared/agents.cjs): the owner's own sign-ins, as pi saved them in ~/.pi/agent/auth.json, which statusd
# sends back refreshed at stop (a subscription login rotates its tokens). Its settings keep it from telling pi.dev anything
# and from setting its own model or provider (the flags of piFlags do, from New session); the rules go in its global
# AGENTS.md, which it reads with the repo's own AGENTS.md or CLAUDE.md.
configurePi() {
  agentDir "$PI_DIR" pi
  local file
  for file in auth.json settings.json AGENTS.md models.json; do
    [ ! -L "$PI_DIR/$file" ] || die "pi's $file is a symlink"
  done
  ! ownAgentAuthIsKey || die "Pi takes its auth.json, and the console sent something else"
  (umask 077 && cp "$OWN_AGENT_AUTH_FILE" "$PI_DIR/auth.json")
  # No models.json: it can point a provider at any address, which would then get its key.
  rm -f "$PI_DIR/models.json"
  jq -n '{enableInstallTelemetry: false, quietStartup: true, collapseChangelog: true}' > "$PI_DIR/settings.json"
  cp "${WOODSHED_RULES_FILE:-/tmp/woodshed-rules.md}" "$PI_DIR/AGENTS.md"
  log "pi runs on the owner's own sign-ins, directly" "(providers: $(jq -r 'keys | join(" ")' "$OWN_AGENT_AUTH_FILE"))"
}
