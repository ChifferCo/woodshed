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
version_of() { /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist"; }
# Of the same length (9.9.9 for 0.1.0), as it is also written over the one inside the app's archive, which holds each
# file's place and size. The app compares that one with the release's: left as it was, it would update forever.
now=$(version_of "$build")
later=${now//[0-9]/9}
ditto "$build" "$work/later/Woodshed.app"
for key in CFBundleShortVersionString CFBundleVersion; do
  /usr/libexec/PlistBuddy -c "Set :$key $later" "$work/later/Woodshed.app/Contents/Info.plist"
done
NOW=$now LATER=$later perl -0777 -pi -e 's/("version":\s*")\Q$ENV{NOW}\E"/$1$ENV{LATER}"/ or die "no version\n"' "$work/later/Woodshed.app/Contents/Resources/app.asar"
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

shows_console() { curl -fsS http://127.0.0.1:9333/json/list | jq -e 'any(.[]; .type == "page" and (.url | startswith("http://localhost:7690/")) and (.title | test("Woodshed")))'; }
is_later() { [ "$(version_of "$app")" = "$later" ]; }
gone() { ! pgrep -f "$app/Contents/MacOS/Woodshed"; }
start() { "$app/Contents/MacOS/Woodshed" --console=localhost:7690 --remote-debugging-port=9333 > "$work/$1.log" 2>&1 & }

# The app menu's update item, through the accessibility a CI machine gives its scripts.
item() { osascript -e "tell application \"System Events\" to tell (first process whose bundle identifier is \"run.woodshed.desktop\") to $1 menu item \"$2\" of menu 1 of menu bar item 2 of menu bar 1"; }
checks() { grep -c 'GET /mac-update.json' "$work/feed.log" || true; }
checked_again() { [ "$(checks)" -gt "$1" ]; }

# What the app opens when it starts itself again, with no flag.
settings="$HOME/Library/Application Support/Woodshed"
mkdir -p "$settings"
echo '{"consoleUrl":"http://localhost:7690/"}' > "$settings/settings.json"

# TEMPORARY, removed before review: pictures of the native menu and notification, through the log.
shot() {
  screencapture -x "$work/$1.png" || return 0
  sips -s format jpeg -s formatOptions 80 "$work/$1.png" --out "$work/$1.jpg" > /dev/null
  echo "SHOT-BEGIN $1"; base64 -b 1000 -i "$work/$1.jpg" | sed 's/^/SHOT:/'; echo "SHOT-END $1"
}
open_menu() { (osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "run.woodshed.desktop")' -e 'set frontmost to true' -e 'click menu bar item 2 of menu bar 1' -e 'end tell' > /dev/null 2>&1 || true) & sleep 2; shot "$1"; osascript -e 'tell application "System Events" to key code 53' || true; sleep 1; }
ditto "$app" "$work/none/Woodshed.app"
perl -0777 -pi -e 's/"updateFeed"/"xpdateFeed"/ or die' "$work/none/Woodshed.app/Contents/Resources/app.asar"
"$work/none/Woodshed.app/Contents/MacOS/Woodshed" --console=localhost:7690 --remote-debugging-port=9333 > "$work/none.log" 2>&1 &
until_true 60 'the app with no feed shows the console' shows_console
sleep 5; open_menu menu-none; pkill -f "$work/none/Woodshed.app/Contents/MacOS/Woodshed"; sleep 4
log "opening version $(version_of "$app")"
start app
until_true 60 'the app shows the console' shows_console
until_true 180 'the update is downloaded' grep -q 'update downloaded' "$work/app.log"
shot note0; sleep 1; shot note1; sleep 3; shot note2; open_menu menu-ready
/usr/bin/log show --last 2m --style compact --predicate 'process == "usernoted" OR process == "NotificationCenter"' 2>/dev/null | grep -i woodshed | tail -8 || true
before=$(checks)
item click "Restart to Update to $later"
until_true 120 "Restart to Update made it version $later" is_later
until_true 60 'it opened again by itself and looked for updates' checked_again "$before"
pkill -f "$app/Contents/MacOS/Woodshed"
until_true 30 'the app has quit' gone
codesign --verify --deep --strict "$app"
before=$(checks)
start updated
until_true 60 'the updated app shows the console' shows_console
until_true 30 'it looked for updates' checked_again "$before"
sleep 5
item exists 'Check for Updates…' | grep -q true || { log 'ERROR: the updated app did not find itself up to date'; exit 1; }
log 'it is up to date'
open_menu menu-check
log 'ok'
