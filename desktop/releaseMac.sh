#!/usr/bin/env bash
# Signs, notarizes and packages the macOS app electron-builder built unsigned. Apple's own tools and Node alone, so
# whatever holds the certificate runs none of the app's npm packages (README.md, "Releasing the macOS app").
#
#   desktop/releaseMac.sh <Woodshed.app> <folder for the results> <the folder's address once released>
#
# Leaves Woodshed-mac.dmg (the download), Woodshed-mac.zip and mac-update.json (what an installed app updates from).
#
#   SIGN_IDENTITY   the certificate's name or SHA-1 in the keychain, a Developer ID Application one for a release
#   NOTARY_KEY_FILE, NOTARY_KEY_ID, NOTARY_ISSUER
#                   the App Store Connect API key Apple's notary service takes; none of the three skips notarization,
#                   which is only for the pull request's check
set -euo pipefail

app=${1:?the .app} out=${2:?the results folder} address=${3:?the address of the results}
here=$(cd "$(dirname "$0")" && pwd)
: "${SIGN_IDENTITY:?}"
log() { printf 'releaseMac: %s\n' "$*"; }
fail() { printf 'releaseMac: ERROR: %s\n' "$*" >&2; exit 1; }

given=0
for name in NOTARY_KEY_FILE NOTARY_KEY_ID NOTARY_ISSUER; do [ -z "${!name:-}" ] || given=$((given + 1)); done
case $given in 0) notarize=no ;; 3) notarize=yes ;; *) fail 'set all of NOTARY_KEY_FILE, NOTARY_KEY_ID and NOTARY_ISSUER, or none' ;; esac

# Apple's timestamp server is asked only for a release: a certificate made for a check needs none.
stamp=--timestamp
entitlements=$here/entitlements.mac.plist
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ "$notarize" = no ]; then
  stamp=--timestamp=none
  # A certificate that is not Apple's has no team, and the hardened runtime then refuses the app's own frameworks.
  cp "$entitlements" "$work/check.plist"
  /usr/libexec/PlistBuddy -c 'Add :com.apple.security.cs.disable-library-validation bool true' "$work/check.plist"
  entitlements=$work/check.plist
fi
sign() { codesign --force "$stamp" --options runtime --sign "$SIGN_IDENTITY" "$@"; }

# From the inside out: a signature covers what it holds, so signing a part later would break the one around it.
log 'signing'
frameworks=$app/Contents/Frameworks
# Every program and library by what it is, not by name: Electron adds some between versions. A bundle's own program is
# signed with its bundle, below.
while IFS= read -r -d '' file; do
  case $file in */"$(basename "${file%%/Versions/*}" .framework)" | *.app/Contents/MacOS/*) continue ;; esac
  case $(file -b "$file") in Mach-O*) sign "$file" ;; esac
done < <(find "$frameworks" -type f -print0)
for part in "$frameworks"/*.framework; do sign "$part"; done
for part in "$frameworks"/*.app; do sign --entitlements "$entitlements" "$part"; done
sign --entitlements "$entitlements" "$app"
codesign --verify --deep --strict --verbose=2 "$app"

# notarytool exits 0 for an app Apple turned down, so its answer is read.
notarize() {
  local answer status id
  answer=$(xcrun notarytool submit "$1" --key "$NOTARY_KEY_FILE" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait --timeout 60m --output-format json)
  status=$(jq -r .status <<< "$answer") id=$(jq -r .id <<< "$answer")
  log "notary: $(basename "$1") $status ($id)"
  [ "$status" = Accepted ] && return
  xcrun notarytool log "$id" --key "$NOTARY_KEY_FILE" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" >&2 || true
  fail "Apple did not notarize $(basename "$1")"
}

mkdir -p "$out"
if [ "$notarize" = yes ]; then
  ditto -c -k --keepParent "$app" "$work/app.zip"
  notarize "$work/app.zip"
  xcrun stapler staple "$app"
fi

log 'packaging'
ditto -c -k --sequesterRsrc --keepParent "$app" "$out/Woodshed-mac.zip"
mkdir "$work/dmg"
ditto "$app" "$work/dmg/Woodshed.app"
ln -s /Applications "$work/dmg/Applications"
# hdiutil fails now and then with "Resource busy" while the system indexes the new volume.
for try in 1 2 3; do
  hdiutil create -quiet -ov -volname Woodshed -srcfolder "$work/dmg" -format UDZO "$out/Woodshed-mac.dmg" && break
  [ "$try" -lt 3 ] || fail 'hdiutil could not make the disk image'
  sleep 5
done
codesign --force "$stamp" --sign "$SIGN_IDENTITY" "$out/Woodshed-mac.dmg"
if [ "$notarize" = yes ]; then
  notarize "$out/Woodshed-mac.dmg"
  xcrun stapler staple "$out/Woodshed-mac.dmg"
  # What Gatekeeper says on a Mac that downloaded them.
  spctl --assess --type execute --verbose=2 "$app"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$out/Woodshed-mac.dmg"
fi

version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
node "$here/updateFeed.mjs" "$version" "$out/Woodshed-mac.zip" "$address/Woodshed-mac.zip" > "$out/mac-update.json"
log "made Woodshed $version in $out"
