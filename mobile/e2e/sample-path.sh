#!/usr/bin/env bash
#
# The judge path on an emulator, driven through adb against the MWA test wallet (fakewallet):
#   Home -> "Try with a sample receipt" -> Review -> connect -> Match -> Result -> sign -> Proof -> Home.
#
#   ADB=/path/to/adb SHOTS=/tmp/shots bash e2e/sample-path.sh
#
# Needs: the app installed (a build whose EXPO_PUBLIC_API_URL reaches a running server), fakewallet installed
# as the only wallet, and on Windows Git Bash MSYS_NO_PATHCONV=1. Nothing here needs SOL: the wallet only signs
# a message; the server pays for the proof.
set -uo pipefail

ADB="${ADB:-adb}"
APP="${APP:-app.costsnap.mobile}"
FW=com.solana.mobilewalletadapter.fakewallet
SHOTS="${SHOTS:-}"
SNAP="${TMPDIR:-/tmp}/costsnap-e2e.xml"
PASS=0; FAIL=0

snap() {
  $ADB shell uiautomator dump /sdcard/costsnap-ui.xml >/dev/null 2>&1
  $ADB shell cat /sdcard/costsnap-ui.xml 2>/dev/null | tr '<' '\n<' > "$SNAP"
}
has() { grep -q -- "$1" "$SNAP"; }
wait_for() { # pattern [timeout]
  local end=$(( SECONDS + ${2:-30} ))
  while [ "$SECONDS" -lt "$end" ]; do snap; has "$1" && return 0; sleep 1; done
  return 1
}
tap() { # pattern
  local c x y
  snap
  c=$(grep -- "$1" "$SNAP" | head -1 | sed -n 's/.*bounds="\[\([0-9]*\),\([0-9]*\)\]\[\([0-9]*\),\([0-9]*\)\]".*/\1 \2 \3 \4/p')
  [ -z "$c" ] && return 1
  x=$(echo "$c" | awk '{print int(($1+$3)/2)}'); y=$(echo "$c" | awk '{print int(($2+$4)/2)}')
  $ADB shell input tap "$x" "$y"
}
shot() { [ -n "$SHOTS" ] && mkdir -p "$SHOTS" && $ADB exec-out screencap -p > "$SHOTS/$1.png"; }
ok() { echo "  PASS  $1"; PASS=$((PASS+1)); }
bad() { echo "  FAIL  $1 -- $2"; FAIL=$((FAIL+1)); }
wallet_approve() { # fragment id
  wait_for "id/$1\"" 30 || return 1
  tap 'id/btn_authorize"' || return 2
  sleep 2
}

echo "=== preflight ==="
$ADB shell pm list packages | grep -q "$FW" || { echo "fakewallet is not installed"; exit 1; }
$ADB shell pm list packages | grep -q "$APP" || { echo "$APP is not installed"; exit 1; }
$ADB shell pm clear "$APP" >/dev/null
$ADB shell am start -n "$APP/.MainActivity" >/dev/null
wait_for 'Try with a sample receipt' 40 && ok "home opens" || { bad "home opens" "no sample button"; exit 1; }
shot 01-home

echo "=== sample path ==="
tap 'Try with a sample receipt'
wait_for 'Find matching payment' 30 && ok "sample opens the review" || bad "sample opens the review" "review not shown"
has 'SAMPLE' && ok "the sample is marked SAMPLE" || bad "the sample is marked SAMPLE" "no SAMPLE tag"
shot 02-review

tap 'Find matching payment'
if wallet_approve authorize; then ok "wallet connects"; else bad "wallet connects" "fakewallet did not ask"; fi
wait_for 'Lock rate for payment' 120 && ok "payments found" || bad "payments found" "match screen not ready"
shot 03-match
if has 'Strong match'; then ok "a strong match is offered"; else bad "a strong match is offered" "no strong match"; fi
tap 'Strong match' >/dev/null 2>&1 || true
tap 'Lock rate for payment'
wait_for 'Sign proof on Solana' 30 && ok "result shows the value" || bad "result shows the value" "result not shown"
has 'Price data by CoinGecko' && ok "CoinGecko attribution on the result" || bad "CoinGecko attribution" "missing"
shot 04-result

tap 'Sign proof on Solana'
if wallet_approve sign_payloads; then ok "wallet signs the proof text"; else bad "wallet signs" "fakewallet did not ask to sign"; fi
wait_for 'Share verification link' 90 && ok "proof written" || bad "proof written" "proof screen not shown"
shot 05-proof

tap '"Done"' || tap 'Done'
wait_for 'Open proof for SAMPLE' 30 && ok "home lists the proof" || bad "home lists the proof" "not listed"
shot 06-home-with-proof

echo "=== $PASS passed, $FAIL failed ==="
[ "$FAIL" -eq 0 ]
