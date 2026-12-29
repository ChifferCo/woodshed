#!/usr/bin/env bash
# Checks an unsigned build of the macOS app the way a person meets it, with a certificate made here in place of the
# release's: releaseMac.sh packages it, the disk image is installed in /Applications, the app opens a dev console, and
# it updates itself to a later version. Only on a CI machine: it trusts that certificate and writes in /Applications.
#
#   desktop/checkMac.sh <Woodshed.app, built with updateFeed http://127.0.0.1:8123/mac-update.json>
set -euo pipefail

[ "${CI:-}" = true ] || { echo 'checkMac: only on a CI machine' >&2; exit 2; }
build=${1:?the .app}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
app=/Applications/Woodshed.app
log() { printf 'checkMac: %s\n' "$*"; }
pids=()
finish() {
  code=$?
  if [ $code -ne 0 ]; then
    for file in "$work"/*.log ~/Library/Caches/run.woodshed.desktop.ShipIt/ShipIt_stderr.log; do
      [ -f "$file" ] && { echo "--- $file"; tail -n 40 "$file"; }
    done
  fi
  pkill -f "$app/Contents/MacOS/Woodshed" || true
  # macOS's own bash (3.2) calls an empty array unset.
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2> /dev/null || true; done
  rm -rf "$work"
  exit $code
}
trap finish EXIT
# until_true <seconds> <what> <command...>: waits for the command to pass
until_true() {
  local left=$1 what=$2
  shift 2
  until "$@" > /dev/null 2>&1; do
    left=$((left - 1))
    [ "$left" -gt 0 ] || { log "ERROR: $what: not in time"; return 1; }
    sleep 1
  done
  log "$what"
}

# A certificate for signing code, in a keychain of its own.
cat > "$work/certificate.conf" <<'CONF'
[req]
distinguished_name = name
x509_extensions = usage
prompt = no
[name]
CN = Woodshed check
[usage]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -config "$work/certificate.conf" -keyout "$work/key.pem" -out "$work/certificate.pem" 2> /dev/null
# The system's openssl: a newer one's p12 is sealed in a way `security` cannot read.
/usr/bin/openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/certificate.pem" -out "$work/certificate.p12" -passout pass:check
security create-keychain -p check "$work/check.keychain-db"
security unlock-keychain -p check "$work/check.keychain-db"
security list-keychains -d user -s "$work/check.keychain-db"
security import "$work/certificate.p12" -k "$work/check.keychain-db" -P check -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k check "$work/check.keychain-db" > /dev/null
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$work/certificate.pem"
export SIGN_IDENTITY='Woodshed check' CHECK_ONLY=1

# As a release job's strict umask unpacks it: releaseMac.sh is to open it to every account again.
chmod -R go-rwx "$build"
# The version a person has, and a later one released since.
later=99.0.0
ditto "$build" "$work/later/Woodshed.app"
for key in CFBundleShortVersionString CFBundleVersion; do
  /usr/libexec/PlistBuddy -c "Set :$key $later" "$work/later/Woodshed.app/Contents/Info.plist"
done
"$here/releaseMac.sh" "$build" "$work/first" http://127.0.0.1:8123
"$here/releaseMac.sh" "$work/later/Woodshed.app" "$work/release" http://127.0.0.1:8123
log "runs on: $(lipo -archs "$build/Contents/MacOS/Woodshed")"
[ "$(lipo -archs "$build/Contents/MacOS/Woodshed" | tr ' ' '\n' | sort | xargs)" = 'arm64 x86_64' ]

log 'installing from the disk image'
rm -rf "$app"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/volume" "$work/first/Woodshed-mac.dmg"
[ "$(readlink "$work/volume/Applications")" = /Applications ]
ditto "$work/volume/Woodshed.app" "$app"
hdiutil detach -quiet "$work/volume"
closed=$(find "$app" ! -type l ! -perm -o=r)
[ -z "$closed" ] || { log "ERROR: only the account that installed it can read: $closed"; exit 1; }
log 'every account can read the installed app'

node "$here/../console/bin/devConsole.mjs" 7690 > "$work/console.log" 2>&1 & pids+=($!)
until_true 30 'the dev console answers' curl -fsS http://127.0.0.1:7690/api/me
(cd "$work/release" && exec python3 -m http.server --bind 127.0.0.1 8123) > "$work/feed.log" 2>&1 & pids+=($!)

version() { /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist"; }
shows_console() { curl -fsS http://127.0.0.1:9333/json/list | jq -e 'any(.[]; .type == "page" and (.url | startswith("http://localhost:7690/")) and (.title | test("Woodshed")))'; }
is_later() { [ "$(version)" = "$later" ]; }
gone() { ! pgrep -f "$app/Contents/MacOS/Woodshed"; }
start() { "$app/Contents/MacOS/Woodshed" --console=localhost:7690 --remote-debugging-port=9333 > "$work/$1.log" 2>&1 & }

log "opening version $(version)"
start app
until_true 60 'the app shows the console' shows_console
until_true 180 'the update is downloaded' grep -q 'update downloaded' "$work/app.log"
pkill -f "$app/Contents/MacOS/Woodshed"
until_true 30 'the app has quit' gone
until_true 120 "the app is version $later" is_later
codesign --verify --deep --strict "$app"
start updated
until_true 60 'the updated app shows the console' shows_console
log 'ok'
