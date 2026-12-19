#!/bin/bash
# Signs in and writes the long-lived token straight into the watcher config.
#
# `claude setup-token` prints the token wrapped across two lines to fit the
# terminal, so copying it by hand reliably loses half of it or drags in a line
# break. This captures the output, rejoins the wrap, and writes the result —
# the token is never displayed and never has to be copied.
#
#   bash watcher/set-token.sh

set -uo pipefail

CONFIG="$HOME/.dialledin/watcher.env"
WORK="$(mktemp -d)"
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT     # the capture holds the token; never leave it behind
CAP="$WORK/capture"

echo
echo "A browser will open. Sign in, approve it, then come back here."
echo "This window carries on by itself once you have."
echo

# `script` keeps the sign-in interactive while also recording what was printed.
script -q "$CAP" claude setup-token

# Colour codes and CR endings first, so later matching sees plain text.
LC_ALL=C sed $'s/\033\\[[0-9;?]*[a-zA-Z]//g' "$CAP" | tr -d '\r' > "$WORK/plain"

# Find the token by its shape rather than by the words around it: start at
# sk-ant-, then keep absorbing following lines for as long as each one is a
# bare run of token characters. The wrapped second half matches; the blank line
# and the "Store this token securely." sentence after it do not, so it stops in
# the right place. Label wording can change without breaking this.
TOKEN="$(awk '
  !found && /sk-ant-/ {
    line = $0
    sub(/^[[:space:]]+/, "", line); sub(/[[:space:]]+$/, "", line)
    tok = substr(line, index(line, "sk-ant-"))
    found = 1
    next
  }
  found {
    line = $0
    sub(/^[[:space:]]+/, "", line); sub(/[[:space:]]+$/, "", line)
    if (line ~ /^[A-Za-z0-9_-]+$/) { tok = tok line; next }
    print tok; printed = 1; exit
  }
  # awk runs END after exit too, so guard against printing the token twice.
  END { if (found && !printed) print tok }
' "$WORK/plain")"

ok=yes
case "$TOKEN" in
  sk-ant-*) ;;
  *) ok=no ;;
esac
if [ "${#TOKEN}" -lt 40 ]; then ok=no; fi

if [ "$ok" = no ]; then
  echo
  echo "Could not read the token from that output. Nothing has been changed."
  echo
  echo "Structure of what was printed, with the content removed — no secrets here."
  echo "Show this to Claude:"
  echo
  awk '{
    s = $0
    gsub(/[[:space:]]+$/, "", s)
    mark = (s ~ /sk-ant-/) ? "  <-- contains sk-ant-" : ""
    shape = (s ~ /^[[:space:]]*[A-Za-z0-9_-]+[[:space:]]*$/) ? "bare-token-chars" : "prose-or-mixed"
    printf "  line %2d: %3d chars, %s%s\n", NR, length(s), shape, mark
  }' "$WORK/plain" | tail -25
  exit 1
fi

# Rewrite just this one line and leave the rest of the config alone.
touch "$CONFIG"
chmod 600 "$CONFIG"
grep -v '^CLAUDE_CODE_OAUTH_TOKEN=' "$CONFIG" > "$WORK/cfg"
printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$TOKEN" >> "$WORK/cfg"
cat "$WORK/cfg" > "$CONFIG"
chmod 600 "$CONFIG"

echo
echo "Done. Saved a ${#TOKEN}-character token to $CONFIG"
echo "Nothing to copy. Start the watcher and push the job."
